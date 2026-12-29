// 11.12.2026 (владелец: «ГСР и ГПР — одно и то же»): вкладка «ГПР» карточки объекта — объединённая, на коде бывшей «ГСР»
// (components/objectGsr, тест — object-gsr.test.mjs). Прежняя «ГПР» (components/gpr, миграция 20270313) из карточки убрана: её
// модель и разбор проверяются здесь без браузера, стенд прежней вкладки не открыть — его сценарии пропускаются (skip ≠ успех).
// Прежняя «ГПР» карточки объекта, этап 3б — просмотр (миграция 20270313, только tender.su10.ru). Окна правки (загрузка графика, ДС,
// редактор договора, смена документа листов, удаление) — этап 3в: на настоящей карточке кнопок правки пока нет ни у кого, а свойство
// editing (обработчики окон) проверяется на стенде /stand/gpr с заглушками: с правом «Объекты» кнопки есть и вызывают обработчик, без права — нет.
// Окно видимых строк (5000 строк: gpr=big), гонки загрузки (latency=400), файл-основание договора без права «Договоры».
// Без браузера: страница PDF для листа («первая страница = N»), источник листов, подписи изменений, разбор отказов функций
// (GP403 / GP404 / GP409 / GP422 → русский текст), границы кода (вкладка между «Смета» и «Площади», только src/api).
// В Chromium на стенде (tests/tender/ui/gpr-stand.js, вымышленные данные): вкладка и ?tab=gpr, пустое состояние, прежний портал,
// шапка и «Основания», поиск и фильтры, шкала с отклонением ДЕМО-01 («Окончание позже на 7 дней»), окно работы и «Открыть лист N»
// (#page=N), листы файлами и документ не PDF / удалённый, договоры и их отметки, история и просмотр прежней редакции, выгрузка Excel
// (читается обратно parseGprExcel), телефон 390, без права правки. Права и запись проверяет tests/db/object-gpr-db.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { PNG_BASE64 } from './lib/gprFiles.mjs'
import { WORKS, baseline, editWorkbook, htmlFile, mdFile, pdfFile, protoHtml, xlsxFile } from './lib/gprSample.mjs'
import { exportGprExcel, parseGprExcel } from '../../src/components/gpr/gprImport.js'
import { GPR_FILTERS } from '../../src/components/gpr/gprModel.js'
import {
  basisDocChoices, buildStagesPayload, contractNumbersOf, defaultFirstPage, describeFileUse, docLabel, flatStages, newDocPlan, pickerProblem, revisePayload, rowChoices,
  sameFileRows, sheetDocChoices, sheetSourceFields, stagesSeenOf,
} from '../../src/components/gpr/gprEditModel.js'
import { MD_REFUSAL, readGraphFile } from '../../src/components/gpr/gprRead.js'
import { GPR_EDITING, canDeleteGraph, canOpenContractFiles, contractStateMark, contractTitle, describeChange, exportFileName, revisionSourceKind, sheetPage } from '../../src/components/gpr/gprView.js'
import { GPR_MISSING_TEXT, gprError, gprErrorInfo, isMissingTable } from '../../src/services/gprErrors.js'

const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8')
const OBJECT = 'obj-gpr'

describe('вкладка «ГПР»: страница листа, источник листов, подписи', () => {
  it('«файл начинается со страницы N»: страница = лист − N + 1; «страницы как в документе»: страница = лист', () => {
    assert.deepEqual(sheetPage({ sheet_mode: 'document', first_page: null }, 140), { page: 140 })
    assert.deepEqual(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 140), { page: 2 })
    assert.deepEqual(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 139), { page: 1 })
    assert.deepEqual(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 143), { page: 5 })
    assert.equal(sheetPage({ sheet_mode: 'offset', first_page: 139 }, 138).problem, 'before_first_page', 'лист раньше первой страницы файла')
    assert.equal(sheetPage({ sheet_mode: 'offset', first_page: null }, 140).problem, 'no_first_page')
    assert.equal(sheetPage({ sheet_mode: 'document' }, null).problem, 'no_sheet')
    assert.equal(sheetPage({ sheet_mode: 'document' }, 0).problem, 'no_sheet')
  })

  it('источник листов: документ карточки, листы файлами, документ удалён (слепок подписи), не указан', () => {
    assert.equal(revisionSourceKind({ source_document_id: 'd1', source_label: 'Прил. 3' }, []), 'document')
    assert.equal(revisionSourceKind({ source_document_id: null, source_label: null }, [{ page: 139 }]), 'sheets')
    assert.equal(revisionSourceKind({ source_document_id: null, source_label: 'Прил. 3' }, []), 'deleted')
    assert.equal(revisionSourceKind({ source_document_id: null, source_label: null }, []), 'none')
    assert.equal(revisionSourceKind(null, []), 'none')
  })

  it('отметки договора по состоянию в реестре, подпись договора, имя файла выгрузки, перечень изменений', () => {
    assert.equal(contractStateMark('active'), null)
    assert.equal(contractStateMark(null), null, 'функции состояний нет — отметок нет')
    assert.equal(contractStateMark('deleted').text, 'Договор удалён из реестра')
    assert.equal(contractStateMark('missing').text, 'Договор удалён из реестра')
    assert.equal(contractStateMark('moved').text, 'Перенесён на другой объект')
    assert.equal(contractTitle({ number: 'ДЕМО-01', date: '2026-11-20' }), 'Договор № ДЕМО-01 от 20.11.2026')
    assert.equal(contractTitle({ number: '' }), 'Договор без номера')
    assert.equal(exportFileName('ЖК "Южный": корпус 1/2', 3, new Date(2026, 11, 8)), 'ГПР — ЖК Южный корпус 1 2 — редакция 3 — 08.12.2026.xlsx')
    assert.deepEqual(
      describeChange({ kind: 'dates', pos_no: '10', code: '02.04', name: 'Демонтаж', was: { start: '2027-01-04', end: '2027-04-08' }, now: { start: '2027-01-04', end: '2027-04-15' } }),
      { label: '№ 10 · 02.04 · Демонтаж', text: 'Сроки: 04.01.2027 — 08.04.2027 → 04.01.2027 — 15.04.2027' },
    )
    assert.match(describeChange({ kind: 'removed', code: '09', name: 'Отделка', was: { start: '2027-01-01', end: null } }).text, /Строка убрана, срок был 01\.01\.2027 — —/)
    assert.match(describeChange({ kind: 'source', by: 'Иванова Анна', at: '2027-02-11T10:30:00Z' }).text, /Иванова Анна/)
  })
})

describe('вкладка «ГПР»: отказы функций → понятный русский текст', () => {
  const gp = (code, message, hint = null, details = null) => ({ code, message, hint, details })
  const text = (e) => gprErrorInfo(e).text

  it('коды GP403 / GP404 / GP409 / GP422: ключ — в message, подробность — в hint', () => {
    assert.equal(text(gp('GP409', 'stale_revision')), 'График изменён другим сотрудником — обновите вкладку')
    assert.equal(gprErrorInfo(gp('GP409', 'stale_revision')).key, 'stale_revision')
    assert.match(text(gp('GP409', 'basis_required')), /Нужно основание ДС/)
    assert.equal(text(gp('GP409', 'stale_export')), 'Выгрузка устарела: в графике есть изменения после неё. Выгрузите график заново')
    assert.equal(text(gp('GP409', 'stages_changed')), 'Этапы изменены, проверьте сопоставление заново')
    assert.match(text(gp('GP409', 'stale_contract')), /Договор изменён другим сотрудником/)
    assert.match(text(gp('GP409', 'contract_taken')), /уже есть в графике/)
    assert.match(text(gp('GP409', 'no_graph')), /График ДГП не добавлен/)
    assert.match(text(gp('GP403', 'forbidden', 'objects_edit')), /Нет доступа.*правка раздела «Объекты»|нужна правка раздела «Объекты»/)
    assert.match(text(gp('GP403', 'forbidden', 'blocked')), /заблокирована/)
    assert.match(text(gp('GP403', 'contracts_forbidden')), /Нет права «Договоры»/)
    assert.match(text(gp('GP403', 'admin_only')), /только администратор/)
    assert.match(text(gp('GP404', 'not_found', 'graph')), /график ДГП не найден/)
    assert.match(text(gp('GP404', 'not_found', 'gpr_contract')), /договор в графике не найден/)
    assert.equal(text(gp('GP422', 'foreign_id', 'basis_document')), 'Документ-основание не относится к этому объекту')
    assert.equal(text(gp('GP422', 'foreign_id', 'sheet_file')), 'Файл листа не относится к этому объекту')
    assert.match(text(gp('GP422', 'basis_not_ds', 'basis_document')), /только дополнительное соглашение/)
    assert.match(text(gp('GP422', 'basis_incomplete', 'basis_document')), /не указаны номер и дата/)
    assert.match(text(gp('GP422', 'contract_not_dp')), /только договор подряда/)
    assert.match(text(gp('GP422', 'contract_deleted')), /удалён из реестра/)
  })

  it('неверные данные: подробность из hint читается человеком (в скобках или по таблице)', () => {
    assert.equal(text(gp('GP422', 'invalid', 'rows_count (нужно от 1 до 5000 строк)')), 'Неверные данные: нужно от 1 до 5000 строк')
    assert.equal(text(gp('GP422', 'invalid', 'parent_cycle')), 'Неверные данные: у строк есть цикл родителей')
    assert.equal(text(gp('GP422', 'invalid', 'source_id:12 (нужен идентификатор без пробелов)')), 'Неверные данные: строка 12: нужен идентификатор без пробелов')
    assert.match(text(gp('GP422', 'invalid', 'stage_milestone (веху привязать нельзя)')), /веху привязать нельзя/)
    assert.match(text(gp('GP422', 'invalid', 'reserved_key (идентификатор вида r<число>-… занят порталом)')), /занят порталом/)
    assert.equal(text(gp('GP422', 'invalid')), 'Неверные данные')
  })

  it('ключ, которого нет в таблице, — текст базы (details); таблицы нет — «ГПР ведётся на tender.su10.ru»; прочие ошибки — как есть', () => {
    assert.equal(text(gp('GP409', 'new_key', null, 'Текст базы')), 'Текст базы')
    assert.deepEqual([gprErrorInfo({ code: 'PGRST205', message: "Could not find the table 'public.gpr_revisions' in the schema cache" }).key, GPR_MISSING_TEXT], ['missing', 'ГПР ведётся на tender.su10.ru'])
    assert.equal(text({ code: '42P01', message: 'relation "gpr_revisions" does not exist' }), GPR_MISSING_TEXT)
    assert.equal(text({ code: 'PGRST202', message: 'Could not find the function public.gpr_import' }), GPR_MISSING_TEXT)
    assert.equal(text({ message: 'Failed to fetch' }), 'Failed to fetch')
    assert.equal(gprErrorInfo({ message: 'Failed to fetch' }).key, null)
    // Уже разобранная ошибка записи не теряет ключ: окно по нему решает, что делать дальше (basis_required → шаг ДС).
    const thrown = gprError(gp('GP409', 'basis_required'))
    assert.deepEqual([thrown.name, thrown.key, thrown.code, thrown.message], ['GprError', 'basis_required', 'GP409', 'Нужно основание ДС: дополнительное соглашение к ДГП'])
    assert.equal(gprErrorInfo(thrown).key, 'basis_required')
    assert.equal(gprErrorInfo(thrown).text, thrown.message)
  })
})

describe('вкладка «ГПР»: права, «таблиц нет» только по признакам прежнего портала', () => {
  it('файл договора — при просмотре или правке «Договоров»; «Удалить график» — по условиям gpr_delete', () => {
    const role = (view, edit) => ({ canView: (x) => view.includes(x), canEdit: (x) => edit.includes(x) })
    assert.equal(canOpenContractFiles(role(['contracts'], [])), true)
    assert.equal(canOpenContractFiles(role([], ['contracts'])), true)
    assert.equal(canOpenContractFiles(role(['objects'], ['objects'])), false, 'права «Объекты» на файлы договоров не хватает')
    assert.equal(canDeleteGraph({ revisionsCount: 1, contractsCount: 0, isAdmin: false }), true)
    assert.equal(canDeleteGraph({ revisionsCount: 2, contractsCount: 0, isAdmin: false }), false, 'несколько редакций — только администратор')
    assert.equal(canDeleteGraph({ revisionsCount: 1, contractsCount: 1, isAdmin: false }), false, 'есть договоры — только администратор')
    assert.equal(canDeleteGraph({ revisionsCount: 3, contractsCount: 4, isAdmin: true }), true)
    assert.deepEqual(Object.keys(GPR_EDITING), ['onAddGraph', 'onAddContract', 'onReviseDates', 'onNewRevision', 'onChangeSheetSource', 'onDeleteGraph', 'onEditContract', 'onDeleteContract', 'onAddStage'])
    assert.deepEqual(Object.values(GPR_EDITING).map((h) => h.label), [
      'Добавить график ДГП', 'Добавить договор подряда', 'Изменить сроки по ДС', 'Загрузить новую редакцию', 'Сменить документ листов', 'Удалить график',
      'Изменить', 'Удалить', 'Добавить этап подрядчика',
    ])
  })

  it('ошибка запроса не выдаётся за прежний портал: колонки или оператора нет — это не «таблиц нет»', () => {
    for (const e of [
      { code: '42703', message: 'column gpr_rows.md_texts does not exist' },
      { code: '42883', message: 'operator does not exist: uuid = text' },
      { code: '42883', message: 'function foo(uuid) does not exist' },
      { code: 'PGRST204', message: "Could not find the 'md_text' column of 'gpr_rows' in the schema cache" },
    ]) {
      assert.equal(isMissingTable(e), false, e.message)
      assert.notEqual(gprErrorInfo(e).key, 'missing', e.message)
      assert.equal(gprErrorInfo(e).text, e.message)
    }
    for (const e of [
      { code: 'PGRST205', message: "Could not find the table 'public.gpr_revisions' in the schema cache" },
      { code: '42P01', message: 'relation "gpr_revisions" does not exist' },
      { code: 'PGRST202', message: 'Could not find the function public.gpr_import(p_object) in the schema cache' },
      { message: 'relation "public.gpr_rows" does not exist' },
    ]) assert.equal(isMissingTable(e), true, e.message)
  })

  it('листы редакции читаются постранично: до 500 листов на редакцию, а PostgREST отдаёт 1000 строк', () => {
    const svc = read('src/services/gpr.js')
    const body = svc.slice(svc.indexOf('export async function loadSheets'), svc.indexOf('// Состояние договоров ГПР'))
    assert.match(body, /fetchAllRows\(/)
    assert.match(body, /\.order\('revision_id', \{ ascending: true \}\)\.order\('page', \{ ascending: true \}\)\.order\('id', \{ ascending: true \}\)/)
  })
})

describe('вкладка «ГПР»: окна правки — документы, повторы, этапы (без браузера)', () => {
  const file = (id, extra = {}) => ({ id, size_bytes: 100, file_name: `${id}.pdf`, owner_type: 'object', owner_id: 'o1', sha256: null, doc_category: null, ...extra })
  const doc = (id, extra = {}) => ({ id, object_id: 'o1', parent_document_id: null, document_type: 'attachment', name: id, document_number: null, document_date: null, order_number: 0, signed_s3_document_id: null, signed: null, ...extra })
  const DOCS = [
    doc('dgp', { document_type: 'general_contract', name: 'Договор генподряда', document_number: 'ДГП-1', document_date: '2026-09-01', signed_s3_document_id: 'f1', signed: file('f1') }),
    doc('app', { parent_document_id: 'dgp', name: 'Приложение 3', document_number: 'Прил. 3', signed_s3_document_id: 'f2', signed: file('f2') }),
    doc('ds', { document_type: 'additional_agreement', name: 'ДС № 1', document_number: '1', document_date: '2027-02-10', signed_s3_document_id: 'f3', signed: file('f3') }),
    doc('ds-app', { parent_document_id: 'ds', name: 'Приложение к ДС', signed_s3_document_id: 'f4', signed: file('f4') }),
    doc('ds0', { document_type: 'additional_agreement', name: 'ДС без реквизитов' }),
    doc('empty', { document_type: 'attachment', name: 'Без файла', parent_document_id: 'dgp' }),
  ]

  it('документы карточки: для листов — любые с подписанным файлом; основание — только ДС и его приложения, у ДС без номера и даты — причина', () => {
    assert.deepEqual(sheetDocChoices(DOCS).map((c) => c.doc.id), ['dgp', 'app', 'ds', 'ds-app'], 'без файла документа нет; договор и приложения идут перед ДС')
    assert.equal(sheetDocChoices(DOCS)[1].label, 'Приложение: Приложение 3 Прил. 3')
    const basis = basisDocChoices(DOCS)
    assert.deepEqual(basis.map((c) => c.doc.id), ['ds', 'ds-app', 'ds0'])
    assert.deepEqual(basis.map((c) => c.problem), [null, null, 'у ДС нет номера или даты'])
    assert.equal(docLabel(DOCS[2]), 'ДС № 1 от 10.02.2027')
    assert.equal(docLabel(DOCS[0]), 'Договор генподряда № ДГП-1 от 01.09.2026')
    assert.deepEqual(contractNumbersOf(DOCS), ['ДГП-1'])
  })

  it('новый документ: листы — приложение к ДГП (а без ДГП — сам ДГП); ДС — additional_agreement, номер и дата обязательны', () => {
    assert.deepEqual(newDocPlan('sheets', DOCS, { name: '', number: 'Прил. 4' }), { type: 'attachment', parentId: 'dgp', name: '', number: 'Прил. 4', date: null })
    assert.equal(newDocPlan('sheets', DOCS, { name: '', number: '' }).error, 'Укажите номер приложения')
    assert.deepEqual(newDocPlan('sheets', [], { name: 'Договор', number: '', date: '2026-09-01' }), { type: 'general_contract', parentId: null, name: 'Договор', number: null, date: '2026-09-01' })
    assert.equal(newDocPlan('sheets', [], { name: '' }).error, 'Укажите наименование договора (ДГП)')
    assert.deepEqual(newDocPlan('basis', DOCS, { name: '', number: '2', date: '2027-03-01' }), { type: 'additional_agreement', parentId: null, name: 'ДС № 2', number: '2', date: '2027-03-01' })
    assert.equal(newDocPlan('basis', DOCS, { number: '', date: '2027-03-01' }).error, 'Укажите номер ДС')
    assert.equal(newDocPlan('basis', DOCS, { number: '2', date: '' }).error, 'Укажите дату ДС')
  })

  it('что мешает продолжить в окне выбора документа', () => {
    const ok = { mode: 'doc', docId: 'app', numbering: 'document', firstPage: '1' }
    assert.equal(pickerProblem('sheets', ok, DOCS), null)
    assert.match(pickerProblem('sheets', { ...ok, docId: '' }, DOCS), /Выберите документ карточки/)
    assert.match(pickerProblem('sheets', { ...ok, numbering: 'offset', firstPage: '' }, DOCS), /целое число от 1/)
    assert.equal(pickerProblem('sheets', { mode: 'none' }, DOCS), null)
    assert.equal(pickerProblem('sheets', { mode: 'files' }, DOCS), null)
    assert.match(pickerProblem('basis', { mode: 'existing', docId: 'ds0' }, DOCS), /не подходит: у ДС нет номера или даты/)
    assert.equal(pickerProblem('basis', { mode: 'existing', docId: 'ds-app' }, DOCS), null)
    assert.match(pickerProblem('basis', { mode: 'new', file: null }, DOCS), /Приложите файл ДС/)
    assert.match(pickerProblem('basis', { mode: 'new', file: {}, dup: { state: 'checking' } }, DOCS), /Проверяем/)
    assert.match(pickerProblem('basis', { mode: 'new', file: {}, dup: { state: 'done', items: [{ kind: 'doc', where: 'документе «ДС № 1»' }] } }, DOCS), /копию не создаём/)
    assert.equal(pickerProblem('basis', { mode: 'new', file: {}, number: '2', date: '2027-03-01', dup: { state: 'done', items: [{ kind: 'other', where: 'листах ГПР' }] } }, DOCS), null, 'повтор в другом месте не блокирует')
    assert.deepEqual(sheetSourceFields({ mode: 'doc', numbering: 'offset', firstPage: '139' }), { sheetMode: 'offset', firstPage: 139 })
    assert.deepEqual(sheetSourceFields({ mode: 'doc', numbering: 'document', firstPage: '139' }), { sheetMode: 'document', firstPage: null })
    assert.equal(defaultFirstPage([141, 139, 140]), 139)
    assert.equal(defaultFirstPage([]), 1)
  })

  it('повторы файла: тот же sha256, а у строки без sha256 — то же имя и размер; где лежит — документ карточки, листы ГПР, смета, договор', () => {
    const rows = [file('a', { sha256: 'x'.repeat(64) }), file('b', { sha256: 'y'.repeat(64), file_name: 'b.pdf' }), file('c', { file_name: 'тот.pdf' }), file('d', { size_bytes: 5, file_name: 'тот.pdf' })]
    assert.deepEqual(sameFileRows(rows, { sha: 'x'.repeat(64), name: 'другое.pdf', size: 100 }).map((m) => m.file.id), ['a'], 'по sha256 имя не важно')
    assert.deepEqual(sameFileRows(rows, { sha: 'z'.repeat(64), name: 'тот.pdf', size: 100 }).map((m) => m.file.id), ['c'], 'без sha256 у строки — имя и размер')
    assert.deepEqual(sameFileRows(rows, { sha: null, name: 'тот.pdf', size: 100 }).map((m) => m.file.id), ['c'], 'файл без sha256 (крупный) — по имени и размеру')
    const docs = [doc('d1', { document_type: 'additional_agreement', name: 'ДС № 1', signed_s3_document_id: 'a', editable_s3_document_id: 'e1' })]
    const where = (f, extra) => describeFileUse({ file: f, sha: true }, { docs, ...extra })
    assert.deepEqual([where(file('a')).kind, where(file('a')).where], ['doc', 'документе «ДС № 1»'])
    assert.match(where(file('e1')).where, /другом файле документа «ДС № 1»/)
    assert.equal(where(file('e1')).kind, 'other')
    assert.equal(where(file('s1', { doc_category: 'gpr_sheet' })).where, 'листах ГПР')
    assert.equal(where(file('s2'), { sheetIds: new Set(['s2']) }).where, 'листах ГПР')
    assert.equal(where(file('k1'), { estimateIds: new Set(['k1']) }).where, 'исходниках сметы')
    assert.equal(where(file('z')).where, 'файлах объекта')
    assert.equal(where(file('c1', { owner_type: 'contract', owner_id: 'k9' }), { contractLabels: new Map([['k9', '№ ДЕМО-01']]) }).where, 'файлах договора № ДЕМО-01')
  })

  it('снимок этапов для p_stages_seen: число этапов и самое позднее updated_at договоров; этапы плоским списком для сопоставления', () => {
    const contracts = [
      { id: 'c1', number: 'ДЕМО-01', counterparty: 'ООО А', updated_at: '2026-12-02T09:00:00.123456+00:00', stages: [{ id: 's1', row_key: 'r1', name: 'Этап 1' }, { id: 's2', row_key: 'r2', name: 'Этап 2' }] },
      { id: 'c2', contract_number: 'ДЕМО-02', counterparty_name: 'ООО Б', updated_at: '2026-12-05T09:00:00.5+00:00', stages: [{ id: 's3', row_key: 'r1', name: 'Этап 3' }] },
    ]
    assert.deepEqual(stagesSeenOf(contracts), { count: 3, changed_at: '2026-12-05T09:00:00.5+00:00' })
    assert.deepEqual(stagesSeenOf([]), { count: 0, changed_at: null })
    const flat = flatStages(contracts)
    assert.deepEqual(flat.map((s) => [s.id, s.contract_number, s.counterparty]), [['s1', 'ДЕМО-01', 'ООО А'], ['s2', 'ДЕМО-01', 'ООО А'], ['s3', 'ДЕМО-02', 'ООО Б']])
  })

  it('поиск строки ДГП для этапа и правки по ДС; проверка этапов перед отправкой; список изменений только по отличающимся строкам', () => {
    const rows = [
      { row_key: 'a', pos_no: '1', code: '02.04', name: 'Демонтаж ограждения', sheet: 140, start_date: '2027-01-04', end_date: '2027-04-15' },
      { row_key: 'b', pos_no: '2', code: '02.04', name: 'Демонтаж кровли', sheet: 141, start_date: '2027-02-04', end_date: '2027-05-15' },
      { row_key: 'm', pos_no: '3', code: '', name: 'Веха ввода', sheet: null, start_date: null, end_date: '2028-12-20' },
    ]
    assert.deepEqual(rowChoices(rows, '02.04').map((r) => r.row_key), ['a', 'b'], 'одинаковые коды — обе работы, различаются № п/п и листом')
    assert.deepEqual(rowChoices(rows, 'кровли').map((r) => r.row_key), ['b'])
    assert.deepEqual(rowChoices(rows, '', { withMilestones: false }).map((r) => r.row_key), ['a', 'b'], 'веху к этапу не привязать')
    const good = { name: 'Этап', start: '2027-01-11', end: '2027-04-22', row_key: 'a' }
    assert.deepEqual(buildStagesPayload([{ ...good, id: 's1' }, { ...good, row_key: 'b' }], rows), {
      stages: [{ id: 's1', name: 'Этап', start: '2027-01-11', end: '2027-04-22', row_key: 'a', sort: 1 }, { name: 'Этап', start: '2027-01-11', end: '2027-04-22', row_key: 'b', sort: 2 }], errors: {},
    })
    const bad = buildStagesPayload([{ ...good, name: ' ' }, { ...good, end: '2027-01-01' }, { ...good, row_key: '' }, { ...good, row_key: 'zz' }, { ...good, row_key: 'm' }, { ...good, start: '' }], rows).errors
    assert.deepEqual(bad, {
      0: 'Укажите наименование этапа', 1: 'Окончание раньше начала', 2: 'Выберите строку ДГП', 3: 'Строки нет в действующей редакции: выберите строку',
      4: 'К вехе этап привязать нельзя', 5: 'Укажите начало и окончание',
    })
    const gone = { ...good, id: 's9', row_key: 'gone', original: { row_key: 'gone', name: 'Этап', start: '2027-01-11', end: '2027-04-22' } }
    assert.deepEqual(buildStagesPayload([gone], rows).errors, {}, 'этап с пропавшей строкой, ничего не менявшийся, сохраняется как есть')
    for (const [what, patch] of [['срок', { end: '2027-04-23' }], ['начало', { start: '2027-01-12' }], ['наименование', { name: 'Этап 1' }], ['строка', { row_key: 'zz' }]]) {
      assert.deepEqual(buildStagesPayload([{ ...gone, ...patch }], rows).errors, { 0: 'Строки нет в действующей редакции: выберите строку' }, `изменили ${what}: база откажет`)
    }
    assert.deepEqual(buildStagesPayload([{ ...gone, row_key: 'a' }], rows).errors, {}, 'выбрана строка действующей редакции — можно')
    assert.deepEqual(revisePayload({ a: { start: '2027-01-04', end: '2027-04-15' }, b: { start: '2027-02-04', end: '2027-05-20' }, m: { start: '', end: '' } }, rows),
      [{ row_key: 'b', start: '2027-02-04', end: '2027-05-20' }, { row_key: 'm', start: null, end: null }], 'без изменений — не в списке; пустая дата — null')
  })

  it('файл графика: .md — отказ с подсказкой, неизвестный тип — отказ, HTML и JSON прототипа читаются', async () => {
    const asFile = (name, text) => ({ name, text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer })
    assert.equal(MD_REFUSAL, 'Загрузка из MD появится позже: загрузите HTML прототипа или файл Excel по шаблону (кнопка «Выгрузить в Excel»)')
    assert.deepEqual(await readGraphFile(asFile('график.md', '# x'), 'o1'), { refusal: MD_REFUSAL })
    assert.match((await readGraphFile(asFile('график.pdf', ''), 'o1')).refusal, /Неизвестный тип файла/)
    const html = await readGraphFile(asFile('график.html', protoHtml()), 'o1')
    assert.equal(html.parsed.ok, true)
    assert.equal(html.parsed.rows.length, 7)
    assert.equal(html.parsed.sheets.length, 2)
    const json = await readGraphFile(asFile('график.json', JSON.stringify(baseline())), 'o1')
    assert.equal(json.parsed.rows.length, 7)
    assert.equal(json.parsed.sheets.length, 0)
  })
})

describe('вкладка «ГПР»: границы кода', () => {
  it('одна вкладка «ГПР» между «Смета» и «Площади» — на коде бывшей «ГСР»; ?tab=gsr ведёт в неё; прежняя «ГПР» не подключена', () => {
    const page = read('src/pages/ObjectDetailPage.jsx')
    assert.match(page, /const OBJECT_TABS = \['info', 'documents', 'warranty', 'retentions', 'estimate', 'gpr', 'areas'\]/)
    assert.match(page, /const OBJECT_TAB_ALIASES = \{ gsr: 'gpr' \}/)
    const iEstimate = page.indexOf("setActiveTab('estimate')")
    const iGpr = page.indexOf("setActiveTab('gpr')")
    const iAreas = page.indexOf("setActiveTab('areas')")
    assert.ok(iEstimate > 0 && iEstimate < iGpr && iGpr < iAreas, 'кнопки: Смета, ГПР, Площади')
    assert.equal(page.indexOf("setActiveTab('gsr')"), -1, 'отдельной кнопки «ГСР» нет')
    assert.match(page, /const ObjectGsrTab = lazy\(\(\) => import\('\.\.\/components\/objectGsr\/ObjectGsrTab'\)\)/)
    assert.match(page, /activeTab === 'gpr' && \([\s\S]{0,200}<Suspense[\s\S]{0,120}<ObjectGsrTab objectId=\{objectId\} objectName=\{object\.name\} \/>/)
    assert.doesNotMatch(page, /components\/gpr\/|GprWorkspace/, 'прежняя «ГПР» из карточки убрана')
  })

  it('запросы — только через src/api; длинные списки — постранично и порциями; запись — семь функций, ключи и порядок как в базе', () => {
    const svc = read('src/services/gpr.js')
    assert.doesNotMatch(svc, /@supabase|supabaseClient/)
    assert.match(svc, /from '\.\.\/api'/)
    assert.match(svc, /fetchAllRows/)
    assert.match(svc, /chunkList/)
    assert.match(svc, /\.order\('sort_no', \{ ascending: true \}\)\.order\('id', \{ ascending: true \}\)/, 'строки редакции — порядок sort_no, id')
    for (const fn of ['gpr_import', 'gpr_revise', 'gpr_contract_save', 'gpr_source_set', 'gpr_contract_delete', 'gpr_contract_states', 'gpr_delete']) {
      assert.match(svc, new RegExp(`'${fn}'`), fn)
    }
    // Все семь есть и в шлюзе: вызов функции вошедшим разрешён строкой osp:allow в миграции.
    const migration = read('migration/yandex/20270313_object_gpr.sql')
    for (const fn of ['gpr_import', 'gpr_revise', 'gpr_contract_save', 'gpr_source_set', 'gpr_contract_delete', 'gpr_contract_states', 'gpr_delete']) {
      assert.match(migration, new RegExp(`-- osp:allow rpc ${fn} authenticated`), fn)
    }
  })

  it('предпросмотр: необязательный page → #page=N только у PDF; прежние вызовы не меняются', () => {
    const preview = read('src/components/S3DocumentPreview.jsx')
    assert.match(preview, /export default function S3DocumentPreview\(\{ doc, onClose, onRenamed, page = null, source = null \}\)/)
    assert.match(preview, /url && pdf && Number\.isInteger\(page\) && page > 0 \? `\$\{url\}#page=\$\{page\}` : url/)
    assert.match(preview, /<iframe src=\{frameSrc\}/)
  })

  it('фильтры вкладки — как в постановке', () => {
    assert.deepEqual(GPR_FILTERS.map((f) => f.label), ['Все работы', 'С договорами подряда', 'С выходом за сроки', 'Требует уточнения'])
  })
})

const launch = browserLaunchOptions()
const EDIT_BUTTONS = /^(Изменить|Удалить|Добавить|Загрузить|Сменить)/

// Стенд прежней вкладки: ?tab=gpr теперь открывает объединённую «ГПР» (object-gsr.test.mjs), прежнюю не открыть ничем.
const OLD_TAB_GONE = 'прежняя вкладка «ГПР» убрана из карточки 11.12.2026 (объединена с «ГСР»: tests/tender/object-gsr.test.mjs)'
describe('вкладка «ГПР»: интерфейс (стенд)', { skip: OLD_TAB_GONE || (!launch && 'Нет Chromium/Chrome/Edge'), timeout: 900000 }, () => {
  let stand
  let browser
  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  // route — адрес внутри приложения (как «прямая ссылка»), query — режим стенда; ждём состояние вкладки (data-gpr-state).
  async function open({ query = 'gpr=sample', route = `/general/objects/${OBJECT}?tab=gpr`, viewport = { width: 1400, height: 1000 }, state = 'ready' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport, acceptDownloads: true })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}${/(^|&)latency=/.test(query) ? '' : '&latency=0'}&${query}`)
    if (state) {
      const ready = (timeout) => page.locator(`.gpr-root[data-gpr-state="${state}"]`).waitFor({ timeout })
      try {
        try {
          await ready(40000)
        } catch {
          // Сервер разработки Vite на загруженной машине иногда не отдаёт модуль страницы («Failed to fetch dynamically imported module»,
          // устаревшие предсобранные зависимости): страница остаётся пустой. Один раз перезагружаем; настоящая ошибка вкладки повторится.
          errors.length = 0
          await page.reload()
          await ready(80000)
        }
      } catch (e) {
        // Не дождались «ready» и после перезагрузки: что было на странице — отличает зависший сервер (страница пуста) от ошибки вкладки.
        const body = await page.evaluate(() => document.body?.innerText?.replace(/\s+/g, ' ').slice(0, 300)).catch(() => 'страница недоступна')
        throw new Error(`${e.message.split('\n')[0]}; на странице: «${body}»; ошибки: ${errors.join(' | ') || 'нет'}`)
      }
    }
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const rowKeys = (page) => page.locator('.gpr-row--work').evaluateAll((els) => els.map((e) => e.dataset.row))
  // Поиск считается с отставанием (useDeferredValue): ждём, пока применён именно этот запрос.
  const search = async (page, text) => {
    await page.fill('.gpr-search', text)
    await page.waitForFunction((t) => document.querySelector('.gpr-toolbar')?.dataset.appliedQuery === t, text)
  }
  // Сколько работ в списке: в разметке только видимая часть, поэтому счёт — по атрибуту области прокрутки.
  const workTotal = (page) => page.locator('.gpr-scroll').getAttribute('data-work-total').then(Number)
  const rendered = (page) => page.locator('.gpr-scroll').getAttribute('data-rendered').then(Number)
  const workName = (page, text) => page.locator('.gpr-work-name', { hasText: text }).first()
  const dialog = (page) => page.locator('.gpr-modal[role="dialog"]')
  // Работа ДГП 02.04 найдена поиском и открыта окном.
  async function openRow(page, query, name) {
    await search(page, query)
    await workName(page, name).click()
    await dialog(page).waitFor()
  }

  it('вкладка «ГПР» между «Смета» и «Площади»: кнопка, прямая ссылка ?tab=gpr и перезагрузка (F5)', async () => {
    const { page, errors, close } = await open({ route: `/general/objects/${OBJECT}`, state: null })
    try {
      await page.locator('.tabs .tab').first().waitFor({ timeout: 120000 })
      assert.deepEqual(await page.locator('.tabs .tab').allTextContents().then((t) => t.map((s) => s.trim())),
        ['Информация', 'Документы', 'Гарантия', 'Гарантийные удержания', 'Смета', 'ГПР', 'Площади', 'ГСР'])
      assert.equal(await page.locator('.gpr-root').count(), 0, 'без ?tab=gpr вкладка не открыта и не грузится')
      await page.locator('.tabs .tab', { hasText: 'ГПР' }).click()
      await page.locator('.gpr-root[data-gpr-state="ready"]').waitFor()
      assert.match(await page.locator('.tabs .tab.active').innerText(), /ГПР/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    const direct = await open()
    try {
      assert.match(await direct.page.locator('.tabs .tab.active').innerText(), /ГПР/, 'прямая ссылка ?tab=gpr')
      await direct.page.reload()
      await direct.page.locator('.gpr-root[data-gpr-state="ready"]').waitFor({ timeout: 120000 })
      assert.match(await direct.page.locator('.tabs .tab.active').innerText(), /ГПР/, 'после F5')
      assert.deepEqual(direct.errors, [])
    } finally {
      await direct.close()
    }
  })

  it('графика нет — «График ДГП не добавлен»; таблиц нет (прежний портал) — «ГПР ведётся на tender.su10.ru»', async () => {
    const empty = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      assert.match(await empty.page.locator('.gpr-root').innerText(), /График ДГП не добавлен/)
      assert.equal(await empty.page.getByRole('button', { name: 'Добавить график ДГП' }).count(), 1, 'администратору — кнопка «Добавить график ДГП»')
      assert.deepEqual(empty.errors, [])
    } finally {
      await empty.close()
    }
    const old = await open({ query: 'gpr=missing', state: 'missing' })
    try {
      assert.match(await old.page.locator('.gpr-root').innerText(), /ГПР ведётся на tender\.su10\.ru/)
      assert.equal(await old.page.locator('.gpr-scroll').count(), 0)
      assert.deepEqual(old.errors, [])
    } finally {
      await old.close()
    }
  })

  it('шапка: редакция, основание, контрольные сроки ДГП; «Основания»: документ карточки открывается предпросмотром, строки договора', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.gpr-head .gpr-h').innerText(), 'Приложение № 3 к ДГП № ДГП-ДЕМО-1 от 01.09.2026')
      const meta = await page.locator('.gpr-head-meta').innerText()
      assert.match(meta, /Редакция № 1/)
      assert.match(meta, /Основание: Первоначальное подписание/)
      const marks = await page.locator('[aria-label="Контрольные сроки ДГП"] li').allInnerTexts()
      assert.equal(marks.length, 4)
      assert.match(marks[0], /п\. 3\.2\.1 Начало строительно-монтажных работ — 01\.12\.2026/)
      assert.match(marks[3], /20\.12\.2028/)
      const basis = page.locator('[aria-label="Основания"]')
      assert.match(await basis.innerText(), /Документ карточки: Приложение № 3, Прил\. 3 \(файл начинается с листа 139\)/)
      await basis.getByRole('button', { name: 'Строки договора-основания (3)' }).click()
      assert.match(await basis.innerText(), /Строка MD № 314\s+п\. 3\.2\.1\. Начало работ — 01\.12\.2026\./)
      await basis.getByRole('button', { name: 'Приложение № 3, Прил. 3' }).click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'Приложение 3.pdf')
      assert.doesNotMatch(await page.getAttribute('.s3-doc-modal-frame', 'src'), /#page=/, 'документ открыт целиком')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('поиск по коду, работе, договору и подрядчику; «Ничего не найдено»; раскрыть и свернуть все', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await workTotal(page), 29, 'по умолчанию раскрыты корни: 8 корней и 21 строка первого уровня; 03.02.01 и 03.02.02 свёрнуты')
      await search(page, '02.04')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-10'], 'по коду: строка и её предок')
      await search(page, 'демонтаж ограждения')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-10'], 'по работе')
      await search(page, 'ДЕМО-01')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-7', 'a3-10'], 'по договору')
      await search(page, 'демо-фундамент')
      assert.deepEqual(await rowKeys(page), ['a3-12', 'a3-13', 'a3-14', 'a3-15', 'a3-16', 'a3-18'], 'по подрядчику (регистр не важен); вложенные открыты')
      assert.match(await page.locator('.gpr-found').innerText(), /Найдено работ: 4/)
      await search(page, 'нет такой работы')
      assert.match(await page.locator('.gpr-nothing').innerText(), /Ничего не найдено/)
      await search(page, '')
      await page.getByRole('button', { name: 'Раскрыть все' }).click()
      assert.equal(await workTotal(page), 31)
      await page.getByRole('button', { name: 'Свернуть все' }).click()
      assert.deepEqual(await rowKeys(page), ['a3-1', 'a3-6', 'a3-12', 'a3-19', 'a3-23', 'a3-26', 'a3-30', 'a3-31'], 'остались только корни')
      await page.getByRole('button', { name: 'Раскрыть: Фундаменты' }).click()
      assert.ok((await rowKeys(page)).includes('a3-13'))
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('фильтры: «С выходом за сроки», «С договорами подряда», «Требует уточнения» (этапы без строки ДГП видны в нём)', async () => {
    const { page, errors, close } = await open()
    try {
      const filter = (name) => page.locator('.gpr-filters button', { hasText: name })
      assert.equal(await filter('Все работы').getAttribute('aria-pressed'), 'true')
      await filter('С выходом за сроки').click()
      assert.equal(await filter('С выходом за сроки').getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-10', 'a3-12', 'a3-13', 'a3-14', 'a3-16'], 'ДЕМО-01 на 02.04, ДЕМО-02 на 03.01 и 03.02.02 — и их предки')
      assert.equal(await page.locator('.gpr-row--orphan').count(), 0, 'у этапа без строки отклонение не считается')
      await filter('С договорами подряда').click()
      assert.deepEqual(await rowKeys(page), ['a3-6', 'a3-7', 'a3-10', 'a3-12', 'a3-13', 'a3-14', 'a3-15', 'a3-16', 'a3-18'])
      await filter('Требует уточнения').click()
      assert.deepEqual(await rowKeys(page), ['a3-12', 'a3-18', 'a3-31'], 'окончание раньше начала, без дат — и родитель первой')
      const orphan = page.locator('.gpr-row--orphan')
      assert.equal(await orphan.count(), 1)
      assert.match(await orphan.innerText(), /ДЕМО-03.*Монтаж фасадной системы.*Строка ДГП отсутствует в действующей редакции/s)
      assert.match(await filter('Требует уточнения').innerText(), /3$/, 'в счётчике: две строки и один этап')
      await search(page, 'дренаж')
      assert.deepEqual(await rowKeys(page), ['a3-12', 'a3-18'], 'фильтр и поиск вместе')
      await filter('Все работы').click()
      await search(page, '')
      assert.equal(await workTotal(page), 29)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ДЕМО-01: этап на 02.04 до 22.04.2027 — на шкале «Окончание позже на 7 дней», полоса выхода у конца этапа', async () => {
    const { page, errors, close } = await open()
    try {
      await search(page, '02.04')
      const stage = page.locator('.gpr-row--stage[data-contract="gc-1"]')
      assert.equal(await stage.count(), 1)
      assert.match(await stage.innerText(), /ДЕМО-01 · ООО «Демо-Монолит»/)
      assert.equal(await stage.locator('.gpr-bar-label').innerText(), 'Окончание позже на 7 дней')
      const dev = await stage.locator('.gpr-bar--dev').boundingBox()
      const bar = await stage.locator('.gpr-bar--stage').boundingBox()
      assert.ok(Math.abs(dev.x + dev.width - (bar.x + bar.width)) <= 1.5, 'полоса выхода — у правого края этапа')
      assert.ok(dev.width > 4 && dev.width < bar.width / 4, `7 дней — малая часть этапа (${dev.width} из ${bar.width})`)
      const work = await page.locator('.gpr-row--work[data-row="a3-10"] .gpr-bar--work').boundingBox()
      assert.ok(Math.abs(dev.x - (work.x + work.width)) <= 2, 'выход начинается там, где кончается работа ДГП')
      // Другие подписи: ранний старт, «Срок ДГП требует уточнения», вехи и «Требует уточнения» без расчёта.
      await search(page, 'ДЕМО-02')
      assert.match(await page.locator('.gpr-row--stage[data-contract="gc-2"]').first().innerText(), /ДЕМО-02/)
      const labels = await page.locator('.gpr-row--stage[data-contract="gc-2"] .gpr-bar-label').allInnerTexts()
      assert.deepEqual(labels.sort(), ['Начало раньше на 5 дней', 'Окончание позже на 10 дней', 'Срок ДГП требует уточнения'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окно работы: сроки, лист, «Открыть лист 140» → предпросмотр на странице 2, «Файл MD», этапы; Escape закрывает сначала предпросмотр', async () => {
    const { page, errors, close } = await open()
    try {
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      const dlg = dialog(page)
      assert.match(await dlg.locator('h3').innerText(), /^02\.04 Демонтаж ограждения котлована$/)
      const text = await dlg.innerText()
      assert.match(text, /Срок по ДГП\s+04\.01\.2027 — 15\.04\.2027/)
      assert.match(text, /Строка MD\s+№ 4530/)
      assert.match(text, /\| 10 \| 02\.04 \| Демонтаж ограждения котлована \|/, 'текст строки MD')
      assert.match(text, /ДЕМО-01 от 20\.11\.2026 · ООО «Демо-Монолит»\s+Демонтаж ограждения \(этап 1\): 11\.01\.2027 — 22\.04\.2027\s+Окончание позже на 7 дней/)
      assert.doesNotMatch(text, /Требует уточнения/)
      const open140 = dlg.getByRole('button', { name: 'Открыть лист 140' })
      await open140.waitFor()
      await page.waitForFunction(() => !document.querySelector('.gpr-modal button[aria-busy="true"]'))
      await open140.click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.match(await page.getAttribute('.s3-doc-modal-frame', 'src'), /#page=2$/, 'файл начинается с листа 139: лист 140 — страница 2')
      const onTop = await page.evaluate(() => {
        const r = document.querySelector('.s3-doc-modal-frame').getBoundingClientRect()
        return Boolean(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.s3-doc-modal-overlay'))
      })
      assert.ok(onTop, 'предпросмотр лежит поверх окна работы, а не под ним')
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'Приложение 3.pdf')
      await page.keyboard.press('Escape')
      await page.locator('.s3-doc-modal-frame').waitFor({ state: 'detached' })
      assert.equal(await dlg.count(), 1, 'Escape закрыл предпросмотр, а не окно работы')
      const [download] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Файл MD' }).click()])
      assert.equal(download.suggestedFilename(), 'Приложение 3.md', '«Файл MD» скачивается, а не открывается во вкладке')
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окно работы: «Требует уточнения» с пояснением, предупреждение о выходе за укрупнённую строку; вехи и строка без дат', async () => {
    const { page, errors, close } = await open()
    try {
      await openRow(page, 'дренаж', 'Устройство дренажа')
      let text = await dialog(page).innerText()
      assert.match(text, /Требует уточнения/)
      assert.match(text, /Окончание \(30\.06\.2027\) раньше начала \(10\.07\.2027\)\. Даты оставлены как в документе/)
      assert.match(text, /ДЕМО-02.*Дренаж.*Срок ДГП требует уточнения/s)
      await page.keyboard.press('Escape')
      await openRow(page, 'кладка наружных', 'Кладка наружных стен')
      text = await dialog(page).innerText()
      assert.match(text, /Срок выходит за даты укрупнённой строки\. Срок укрупнённой строки «Надземная часть» — 01\.06\.2027 — 30\.04\.2028; окончание позже на 46 дней\./)
      assert.doesNotMatch(text, /Требует уточнения/)
      await page.keyboard.press('Escape')
      await openRow(page, 'отделка квартир', 'Отделка квартир')
      text = await dialog(page).innerText()
      assert.match(text, /Срок по ДГП\s+Сроков нет/)
      assert.match(text, /В документе у работы нет сроков/)
      assert.match(text, /Этапов подрядчиков по этой работе нет/)
      await page.keyboard.press('Escape')
      await openRow(page, 'сдача корпуса', 'Сдача корпуса в эксплуатацию')
      assert.match(await dialog(page).innerText(), /Веха: 20\.12\.2028/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('документ с листами — не PDF: «Лист не открывается: файл не PDF»; документ удалён из карточки: «Документ удалён из карточки: <слепок>»', async () => {
    const word = await open({ query: 'gpr=sample&src=docx' })
    try {
      await openRow(word.page, '02.04', 'Демонтаж ограждения котлована')
      const text = await dialog(word.page).innerText()
      assert.match(text, /Лист не открывается: файл не PDF/)
      assert.equal(await dialog(word.page).getByRole('button', { name: /Открыть лист/ }).count(), 0)
      assert.equal(await dialog(word.page).getByRole('button', { name: 'Файл MD' }).count(), 1, '.md у документа есть и при листе не в PDF')
      assert.deepEqual(word.errors, [])
    } finally {
      await word.close()
    }
    const gone = await open({ query: 'gpr=sample&src=deleted' })
    try {
      assert.match(await gone.page.locator('[aria-label="Основания"]').innerText(), /Документ удалён из карточки: Приложение № 3, Прил\. 3/)
      await openRow(gone.page, '02.04', 'Демонтаж ограждения котлована')
      const text = await dialog(gone.page).innerText()
      assert.match(text, /Документ удалён из карточки: Приложение № 3, Прил\. 3/)
      assert.equal(await dialog(gone.page).getByRole('button', { name: /Открыть лист/ }).count(), 0)
      assert.equal(await dialog(gone.page).getByRole('button', { name: 'Файл MD' }).count(), 0)
      assert.deepEqual(gone.errors, [])
    } finally {
      await gone.close()
    }
  })

  it('«Договоры подряда»: карточки, «Договор удалён из реестра», «Перенесён на другой объект», «Строка ДГП отсутствует», основание', async () => {
    const { page, errors, close } = await open()
    try {
      const cards = page.locator('.gpr-contract')
      assert.equal(await cards.count(), 4)
      const c1 = page.locator('[data-gpr-contract="gc-1"]')
      assert.match(await c1.locator('h4').innerText(), /^Договор № ДЕМО-01 от 20\.11\.2026$/)
      assert.match(await c1.innerText(), /ООО «Демо-Монолит»/)
      assert.doesNotMatch(await c1.innerText(), /удалён из реестра|Перенесён/)
      assert.match(await c1.locator('tr[data-stage="gs-1"]').innerText(), /Демонтаж ограждения \(этап 1\)\s+11\.01\.2027 — 22\.04\.2027\s+02\.04 Демонтаж ограждения котлована\s+Окончание позже на 7 дней/)
      assert.match(await c1.locator('tr[data-stage="gs-2"]').innerText(), /—$/, 'без отклонения — прочерк')
      assert.match(await page.locator('[data-gpr-contract="gc-2"]').innerText(), /Договор удалён из реестра/)
      assert.match(await page.locator('[data-gpr-contract="gc-2"] tr[data-stage="gs-6"]').innerText(), /03\.04 Устройство дренажа\s+Срок ДГП требует уточнения/)
      assert.match(await page.locator('[data-gpr-contract="gc-3"]').innerText(), /Перенесён на другой объект/)
      assert.match(await page.locator('[data-gpr-contract="gc-3"] tr[data-stage="gs-7"]').innerText(), /Строка ДГП отсутствует в действующей редакции/)
      assert.match(await page.locator('[data-gpr-contract="gc-2"] .gpr-contract-basis').innerText(), /Документ-основание удалён: Протокол согласования/)
      assert.equal(await page.getByRole('button', { name: 'Изменить', exact: true }).count(), 4, 'у каждого договора — «Изменить»')
      assert.equal(await page.getByRole('button', { name: 'Удалить', exact: true }).count(), 4, 'и «Удалить»')
      await c1.getByRole('button', { name: /Договор генерального подряда/ }).click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'Договор генподряда.pdf')
      await page.locator('.s3-doc-modal-close').click()
      await c1.locator('tr[data-stage="gs-1"] .gpr-link').click()
      assert.match(await dialog(page).locator('h3').innerText(), /02\.04 Демонтаж ограждения котлована/, 'работа ДГП из карточки договора открывается окном')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('история редакций: список, перечень изменений, прежняя редакция — только просмотр; ДС и листы файлами у действующей', async () => {
    const { page, errors, close } = await open({ query: 'gpr=history' })
    try {
      assert.match(await page.locator('.gpr-head-meta').innerText(), /Редакция № 2 · Основание: ДС № 1 от 10\.02\.2027 · Петров Пётр/)
      assert.match(await page.locator('[aria-label="Основания"]').innerText(), /Редакция № 1: Листы приложения: Лист 139\s+Лист 140/, 'листы остались у прежней редакции')
      // Окно работы: ДС и лист-картинка прежней редакции.
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      const dlg = dialog(page)
      assert.match(await dlg.innerText(), /Сроки изменены ДС № 1 от 10\.02\.2027\. Открыть ДС/)
      assert.match(await dlg.innerText(), /Срок по ДГП\s+04\.01\.2027 — 15\.04\.2027/)
      await dlg.getByRole('button', { name: 'Открыть ДС' }).click()
      await page.locator('.s3-doc-modal-frame').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'ДС 1.pdf')
      await page.locator('.s3-doc-modal-close').click()
      const sheet = dlg.getByRole('button', { name: 'Открыть лист 140' })
      await page.waitForFunction(() => document.querySelector('.gpr-modal button[aria-busy="true"]') === null)
      await sheet.click()
      await page.locator('.s3-doc-modal-img').waitFor()
      assert.equal(await page.locator('.s3-doc-modal-title').innerText(), 'лист-140.png', 'лист — файл gpr_revision_sheets той редакции, на которую указывает строка')
      assert.equal(await dlg.getByRole('button', { name: 'Файл MD' }).count(), 0)
      await page.locator('.s3-doc-modal-close').click()
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached' })

      await page.getByRole('button', { name: /История редакций \(2\)/ }).click()
      const items = page.locator('.gpr-history-item')
      assert.equal(await items.count(), 2)
      assert.match(await items.nth(0).innerText(), /Редакция № 2\s+Действующая\s+Открыта на вкладке\s+ДС № 1 от 10\.02\.2027\s+Петров Пётр, 11\.02\.2027, \d\d:\d\d · строк: 31/)
      assert.match(await items.nth(1).innerText(), /Редакция № 1\s+Прежняя\s+Первоначальное подписание/)
      assert.equal(await items.nth(0).getByRole('button', { name: /Открыть/ }).count(), 0, 'открытую редакцию открывать не нужно')
      await items.nth(0).getByRole('button', { name: 'Изменения' }).click()
      assert.match(await items.nth(0).innerText(), /№ 10 · 02\.04 · Демонтаж ограждения котлована: Сроки: 04\.01\.2027 — 08\.04\.2027 → 04\.01\.2027 — 15\.04\.2027/)
      await items.nth(1).getByRole('button', { name: 'Изменения' }).click()
      assert.match(await items.nth(1).innerText(), /Перечня изменений нет/)
      await items.nth(1).getByRole('button', { name: 'Открыть для просмотра' }).click()
      await dialog(page).waitFor({ state: 'detached' })

      const banner = page.locator('[data-gpr-banner="archived"]')
      await banner.waitFor()
      assert.match(await banner.innerText(), /Прежняя редакция № 1 — только просмотр/)
      assert.equal(await page.locator('.gpr-root').getAttribute('data-revision'), '1')
      assert.equal(await page.locator('.gpr-contracts').count(), 0, 'этапы относятся к действующей редакции')
      assert.equal(await page.locator('.gpr-row--stage').count(), 0)
      assert.equal(await page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0)
      await search(page, '02.04')
      await workName(page, 'Демонтаж ограждения котлована').click()
      assert.match(await dialog(page).innerText(), /Срок по ДГП\s+04\.01\.2027 — 08\.04\.2027/, 'в прежней редакции — прежний срок')
      assert.doesNotMatch(await dialog(page).innerText(), /Сроки изменены/)
      await page.keyboard.press('Escape')
      await banner.getByRole('button', { name: 'Открыть действующую' }).click()
      await page.locator('.gpr-root[data-revision="2"]').waitFor()
      assert.equal(await page.locator('[data-gpr-banner="archived"]').count(), 0)
      assert.equal(await page.locator('.gpr-contract').count(), 4)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Выгрузить в Excel»: файл скачивается и читается обратно parseGprExcel — те же строки, паспорт редакции', async () => {
    const { page, errors, close } = await open()
    try {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Выгрузить в Excel' }).click()])
      assert.match(download.suggestedFilename(), /^ГПР — ЖК Пример, корпус 1 — редакция 1 — \d\d\.\d\d\.\d{4}\.xlsx$/)
      const bytes = fs.readFileSync(await download.path())
      const parsed = parseGprExcel(new Uint8Array(bytes), { objectId: OBJECT })
      assert.deepEqual(parsed.errors, [])
      assert.equal(parsed.ok, true)
      assert.equal(parsed.rows.length, 31, 'столько же строк, сколько в редакции')
      const fingerprint = await page.evaluate(() => window.__fakeDb.gpr_revisions.find((r) => r.status === 'active').fingerprint)
      assert.match(fingerprint, /^[0-9a-f]{64}$/)
      assert.deepEqual(parsed.passport, {
        object_id: OBJECT, object_name: 'ЖК Пример, корпус 1', contract_no: 'ДГП-ДЕМО-1', revision_id: 'gr-1', revision_no: '1', fingerprint,
      })
      const row = parsed.rows.find((r) => r.code === '02.04')
      assert.equal(row.name, 'Демонтаж ограждения котлована')
      assert.equal(row.start, '2027-01-04')
      assert.equal(row.end, '2027-04-15')
      assert.equal(row.sheet, 140)
      assert.equal(row.parent_source_id, 'a3-6')
      assert.equal(parsed.file_keys['a3-10'], 'a3-10', 'ID строки — ключ портала (ступень 0 сопоставления)')
      assert.equal(await page.getByRole('button', { name: 'Выгрузить в Excel' }).isEnabled(), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: страница не шире окна, шкала прокручивается в своём блоке, окна — на весь экран', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 900 } })
    try {
      const m = await page.evaluate(() => {
        const scroll = document.querySelector('.gpr-scroll')
        return { doc: document.documentElement.scrollWidth, win: window.innerWidth, scroll: scroll.scrollWidth, client: scroll.clientWidth, left: document.querySelector('.gpr-left').getBoundingClientRect().width }
      })
      assert.ok(m.doc <= m.win, `страница шире окна: ${m.doc} > ${m.win}`)
      assert.ok(m.scroll > m.client * 2, `шкала прокручивается вбок: ${m.scroll} против ${m.client}`)
      assert.ok(m.left < 200, `левая колонка уже: ${m.left}`)
      await page.locator('.gpr-scroll').evaluate((el) => { el.scrollLeft = 300 })
      const stuck = await page.locator('.gpr-row--work .gpr-left').first().boundingBox()
      assert.ok(stuck.x < 80, `колонка работ остаётся у левого края при прокрутке: ${stuck.x}`)
      const card = await page.locator('.gpr-contract').first().boundingBox()
      assert.ok(card.x + card.width <= 392, 'карточки договоров помещаются в экран')
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      const box = await dialog(page).boundingBox()
      assert.ok(box.width <= 390 && box.width >= 380, `окно работы на весь экран: ${box.width}`)
      assert.ok(box.height >= 800, `окно работы на всю высоту: ${box.height}`)
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390)
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.getByRole('button', { name: /История редакций/ }).click()
      assert.ok((await dialog(page).boundingBox()).width <= 390)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ———— Окна правки (этап 3в) ————
  const editBar = (page) => page.getByRole('group', { name: 'Правка графика' })
  const fileInput = (page) => page.locator('.gpr-modal input[type="file"]').first()
  const primary = (page, name) => page.locator('.gpr-modal').getByRole('button', { name, exact: true })
  const dbRows = (page, table) => page.evaluate((t) => window.__fakeDb[t].map((r) => ({ ...r })), table)
  const rpcCalls = (page, name) => page.evaluate((n) => window.__supabaseStats.requests.filter((r) => r.table === `rpc:${n}`).map((r) => r.args), name)
  const docCount = (page) => page.evaluate(() => window.__fakeDb.object_documents.filter((d) => d.object_id === 'obj-gpr').length)
  const nextStep = async (page, label = 'Далее') => { await primary(page, label).click() }
  // Excel, выгруженный кнопкой вкладки (как это делает человек), → байты.
  async function exportedXlsx(page) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Выгрузить .*в Excel/ }).click()])
    return new Uint8Array(fs.readFileSync(await download.path()))
  }
  // Окно «Загрузить новую редакцию»: файл выбран, ждём сводку.
  async function openUpload(page, name, file) {
    await editBar(page).getByRole('button', { name }).click()
    await fileInput(page).setInputFiles(file)
    await page.locator('[data-summary], [data-refusal]').first().waitFor()
  }

  it('кнопки правки: в шапке — у сотрудника с правом «Объекты»; «Удалить график» — по условиям gpr_delete; без права, у прежней редакции — нет', async () => {
    const head = ['Добавить договор подряда', 'Изменить сроки по ДС', 'Загрузить новую редакцию', 'Сменить документ листов']
    for (const [query, expectDelete, why] of [
      ['gpr=sample', true, 'администратор — всегда'],
      ['gpr=sample&asRole=engineer', false, 'есть договоры'],
      ['gpr=sample&contracts=0&asRole=engineer', true, 'одна редакция, договоров нет'],
      ['gpr=history&contracts=0&asRole=engineer', false, 'две редакции'],
      ['gpr=history&contracts=0', true, 'администратор — всегда'],
    ]) {
      const one = await open({ query })
      try {
        assert.equal(await one.page.locator('.gpr-root').getAttribute('data-can-edit'), '1')
        const names = await editBar(one.page).getByRole('button').allInnerTexts()
        assert.deepEqual(names.filter((n) => n !== 'Удалить график'), head, query)
        assert.equal(names.includes('Удалить график'), expectDelete, `${query}: ${why}`)
        assert.deepEqual(one.errors, [])
      } finally {
        await one.close()
      }
    }
    const viewer = await open({ query: 'gpr=sample&noEdit=objects' })
    try {
      assert.equal(await viewer.page.locator('.gpr-root').getAttribute('data-can-edit'), '0')
      assert.equal(await editBar(viewer.page).count(), 0)
      assert.equal(await viewer.page.getByRole('button', { name: EDIT_BUTTONS }).count(), 0, 'ни в шапке, ни у договоров')
      assert.equal(await viewer.page.getByRole('button', { name: 'Выгрузить в Excel' }).count(), 1, 'выгрузка и история — всем')
    } finally {
      await viewer.close()
    }
    const empty = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      assert.equal(await empty.page.getByRole('button', { name: 'Добавить график ДГП' }).count(), 1)
    } finally {
      await empty.close()
    }
    const emptyViewer = await open({ query: 'gpr=empty&noEdit=objects', state: 'empty' })
    try {
      assert.equal(await emptyViewer.page.getByRole('button', { name: /Добавить/ }).count(), 0, 'без права «Объекты» кнопки «Добавить график ДГП» нет')
    } finally {
      await emptyViewer.close()
    }
    const history = await open({ query: 'gpr=history' })
    try {
      await history.page.getByRole('button', { name: /История редакций/ }).click()
      await history.page.locator('.gpr-history-item[data-status="archived"]').getByRole('button', { name: 'Открыть для просмотра' }).click()
      await history.page.locator('[data-gpr-banner="archived"]').waitFor()
      assert.equal(await editBar(history.page).count(), 0, 'прежняя редакция — только просмотр')
    } finally {
      await history.close()
    }
  })

  it('«Добавить график ДГП»: HTML прототипа → сводка → листы файлами → график на вкладке; повторная загрузка того же файла — «Изменений нет», ДС не спрашивается', async () => {
    const { page, errors, close } = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      const docs0 = await docCount(page)
      const sheets0 = (await dbRows(page, 's3_documents')).filter((f) => f.doc_category === 'gpr_sheet').length
      await page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      await fileInput(page).setInputFiles(htmlFile('график.html', protoHtml()))
      const summary = page.locator('[data-summary]')
      await summary.waitFor()
      const text = await summary.innerText()
      assert.match(text, /Строк: 7, вех: 0, «Требует уточнения»: 1/)
      assert.match(text, /Листов в файле: 2 \(номера в строках: 139, 140\)/)
      assert.match(text, /Номер ДГП в файле: ДГП-ДЕМО-1 · проект: ЖК Пример, корпус 1/)
      assert.equal(await page.locator('[data-other-object]').count(), 0, 'файл этого объекта: подтверждение не нужно')
      assert.equal(await summary.getByLabel('Номер ДГП').inputValue(), 'ДГП-ДЕМО-1')
      await nextStep(page)
      const sheets = page.locator('[data-picker="sheets"]')
      assert.equal(await sheets.getByLabel('Листы из файла графика').isChecked(), true, 'листы файла — по умолчанию, если документ не выбран')
      await nextStep(page, 'Загрузить график')
      const result = page.locator('[data-result="done"]')
      await result.waitFor()
      assert.match(await result.innerText(), /График загружен\. Редакция № 1: строк — 7/)
      assert.equal(await docCount(page), docs0, 'листы — файлы объекта, в «Документах» ничего не появилось')
      const sheetFiles = (await dbRows(page, 's3_documents')).filter((f) => f.doc_category === 'gpr_sheet')
      assert.equal(sheetFiles.length - sheets0, 2, 'листы загружены файлами объекта категории gpr_sheet')
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.locator('.gpr-root[data-gpr-state="ready"]').waitFor()
      assert.equal(await page.locator('.gpr-root').getAttribute('data-revision'), '1')
      assert.equal(await workTotal(page), 7, 'раскрыты корни и первый уровень: все 7 строк файла')
      assert.match(await page.locator('[aria-label="Основания"]').innerText(), /Листы приложения: Лист 139\s+Лист 140/)
      const [rev] = await dbRows(page, 'gpr_revisions')
      assert.equal(rev.format, 'prototype')
      assert.equal(rev.source_document_id, null)
      assert.equal((await dbRows(page, 'gpr_revision_sheets')).length, 2)

      // Тот же файл ещё раз: пробный вызов без основания → «Изменений нет», ДС не спрашивается, ничего не создаётся.
      await openUpload(page, 'Загрузить новую редакцию', htmlFile('график.html', protoHtml()))
      await nextStep(page)
      await nextStep(page)
      const same = page.locator('[data-result="same"]')
      await same.waitFor()
      assert.match(await same.innerText(), /Изменений нет\. График совпадает с действующей редакцией № 1/)
      assert.equal(await page.locator('[data-step="basis"]').count(), 0, 'ДС не спрашивается')
      assert.equal(await docCount(page), docs0)
      assert.equal((await dbRows(page, 'gpr_revisions')).length, 1)
      assert.equal((await dbRows(page, 'gpr_revision_sheets')).length, 2, 'листы второй раз не загружались')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('загрузка: «Это график другого объекта?» требует подтверждения; паспорт чужого объекта, .md и ошибки файла — отказ; «Далее» заблокирована', async () => {
    const { page, errors, close } = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      await page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      const next = primary(page, 'Далее')
      assert.equal(await next.isDisabled(), true, 'файла ещё нет')
      await fileInput(page).setInputFiles(htmlFile('другой.html', protoHtml(baseline({ project: 'Школа на 1100 мест', contractNo: 'ТГ-999' }))))
      const other = page.locator('[data-other-object]')
      await other.waitFor()
      assert.match(await other.innerText(), /Это график другого объекта\?[\s\S]*Номер ДГП в файле \(«ТГ-999»\) не совпадает[\s\S]*Название проекта в файле \(«Школа на 1100 мест»\)/)
      assert.equal(await next.isDisabled(), true, 'без подтверждения дальше нельзя')
      await other.getByRole('checkbox').check()
      assert.equal(await next.isDisabled(), false)
      await other.getByRole('checkbox').uncheck()

      // Паспорт Excel другого объекта — не подтверждение, а отказ.
      const foreign = exportGprExcel({
        rows: WORKS.map(([id, no, code, name, start, end, parent], i) => ({ row_key: id, parent_key: parent, sort_no: i + 1, pos_no: no, code, work_type: 'Строительные', name, start_date: start, end_date: end })),
        passport: { object_id: 'obj-foreign', object_name: 'Школа на 1100 мест', contract_no: 'ТГ-999', revision_id: 'gr-x', revision_no: 1, fingerprint: 'f'.repeat(64) },
      })
      await fileInput(page).setInputFiles(xlsxFile('чужой.xlsx', foreign))
      await page.locator('[data-summary] [role="alert"]').waitFor()
      assert.match(await page.locator('[data-summary] [role="alert"]').innerText(), /Файл выгружен из графика другого объекта «Школа на 1100 мест»/)
      assert.equal(await next.isDisabled(), true)
      assert.equal(await page.locator('[data-other-object]').count(), 0)

      await fileInput(page).setInputFiles(mdFile())
      await page.locator('[data-refusal]').waitFor()
      assert.equal(await page.locator('[data-refusal]').innerText(), 'Загрузка из MD появится позже: загрузите HTML прототипа или файл Excel по шаблону (кнопка «Выгрузить в Excel»)')
      assert.equal(await page.locator('[data-summary]').count(), 0)
      assert.equal(await next.isDisabled(), true)

      const broken = baseline()
      broken.works[2].id = ''
      await fileInput(page).setInputFiles(htmlFile('с ошибкой.html', protoHtml(broken)))
      await page.locator('[data-summary] [role="alert"]').waitFor()
      assert.match(await page.locator('[data-summary] [role="alert"]').innerText(), /Ошибки в файле \(\d+\)[\s\S]*Строка 3: У строки нет идентификатора/)
      assert.equal(await next.isDisabled(), true, 'ошибки разбора блокируют загрузку')
      assert.equal(await page.evaluate(() => window.__fakeDb.gpr_revisions.length), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новая редакция из Excel с ДС: пара «по похожему наименованию» с этапом требует подтверждения; ДС выбирается из карточки; этап остаётся на строке', async () => {
    const { page, errors, close } = await open()
    try {
      const docs0 = await docCount(page)
      const book = editWorkbook(await exportedXlsx(page), {
        withoutPassport: true,
        edit: ({ code }) => (code === '02.04' ? { end: '2027-04-20' } : code === '02.01' ? { name: 'Разработка котлованов' } : null),
      })
      await openUpload(page, 'Загрузить новую редакцию', xlsxFile('график-правка.xlsx', book))
      assert.match(await page.locator('[data-summary]').innerText(), /Строк: 31/)
      await nextStep(page)
      assert.equal(await page.locator('[data-picker="sheets"]').getByLabel('Без листов').isChecked(), true, 'в Excel листов нет')
      await nextStep(page)
      await page.locator('[data-step="basis"]').waitFor()
      assert.match(await page.locator('.gpr-modal').innerText(), /График отличается от действующей редакции № 1/)
      const ds = page.getByLabel('ДС из документов карточки')
      assert.equal(await ds.inputValue(), '', 'ДС не подставляется сам: нужен выбор')
      assert.equal(await primary(page, 'Далее').isDisabled(), true)
      await ds.selectOption('od-ds1')
      await nextStep(page)
      await page.locator('[data-step="match"]').waitFor()
      const panel = page.locator('.gpr-match')
      assert.match(await panel.innerText(), /Сопоставлено строк: 31 из 31 прежних[\s\S]*по коду и похожему наименованию — 1/)
      const pair = panel.locator('[data-pair="a3-7"]')
      assert.match(await pair.innerText(), /02\.01: было «Разработка котлована» → станет «Разработка котлованов»[\s\S]*Этапы: ДЕМО-01 · ООО «Демо-Монолит»: Разработка грунта котлована/)
      const load = primary(page, 'Загрузить редакцию')
      assert.equal(await load.isDisabled(), true, 'пара с этапом не подтверждена')
      await pair.getByRole('checkbox').check()
      assert.equal(await load.isDisabled(), false)
      await load.click()
      const result = page.locator('[data-result="done"]')
      await result.waitFor()
      assert.match(await result.innerText(), /Новая редакция загружена\. Редакция № 2: строк — 31, сопоставлено — 31, добавлено — 0, убрано — 0, изменено — 1/)
      // Этап ДЕМО-03 стоит на строке, которой в графике нет и раньше: он в списке, а этап на переименованной строке — нет.
      const stale = await page.locator('[data-missing-stages]').innerText()
      assert.match(stale, /Этапы, чья строка ДГП пропала \(1\)[\s\S]*ДЕМО-03: Монтаж фасадной системы/)
      assert.doesNotMatch(stale, /ДЕМО-01/)
      assert.equal(await docCount(page), docs0, 'ДС выбран из карточки: новых документов нет')
      const [dry, final] = await rpcCalls(page, 'gpr_import')
      assert.equal(dry.p_basis, null, 'пробный вызов — без основания')
      assert.deepEqual(final.p_basis, { document_id: 'od-ds1' })
      assert.equal(final.p_stages_seen.count, 7, 'снимок этапов на момент предпросмотра')
      assert.ok(Object.keys(final.p_map).length === 31)
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.locator('.gpr-root[data-revision="2"]').waitFor()
      assert.match(await page.locator('.gpr-head-meta').innerText(), /Основание: ДС № 1 от 10\.02\.2027/)
      await search(page, 'котлованов')
      assert.equal(await page.locator('.gpr-row--stage[data-stage="gs-2"]').count(), 1, 'этап остался на переименованной строке')
      await search(page, '02.04')
      assert.equal(await page.locator('.gpr-row--stage[data-stage="gs-1"] .gpr-bar-label').innerText(), 'Окончание позже на 2 дня', 'срок 02.04 теперь до 20.04.2027')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новая редакция: строка с этапом пропала — «Строка пропала» разрешает загрузку, этап остаётся с отметкой; ID из паспорта сопоставляют без подтверждений', async () => {
    const { page, errors, close } = await open()
    try {
      const raw = await exportedXlsx(page)
      // Паспорт на месте: ID строк используются (ступень 0), правка срока не требует подтверждений.
      await openUpload(page, 'Загрузить новую редакцию', xlsxFile('с-паспортом.xlsx', editWorkbook(raw, { edit: ({ code }) => (code === '02.04' ? { end: '2027-04-12' } : null) })))
      await nextStep(page)
      await nextStep(page)
      await page.getByLabel('ДС из документов карточки').selectOption('od-ds1')
      await nextStep(page)
      const panel = page.locator('.gpr-match')
      await panel.waitFor()
      assert.match(await panel.innerText(), /по ID строки — 31/)
      assert.equal(await panel.locator('[data-pair], [data-orphan]').count(), 0)
      assert.equal(await primary(page, 'Загрузить редакцию').isEnabled(), true, 'решать нечего')
      await page.locator('.gpr-modal').getByRole('button', { name: 'Отмена' }).click()

      // Строки «02.01» с этапом в файле нет: пара не найдена → решение пользователя.
      await openUpload(page, 'Загрузить новую редакцию', xlsxFile('без-строки.xlsx', editWorkbook(raw, { withoutPassport: true, dropCodes: ['02.01'] })))
      await nextStep(page)
      await nextStep(page)
      await page.getByLabel('ДС из документов карточки').selectOption('od-ds1')
      await nextStep(page)
      const orphan = page.locator('[data-orphan="a3-7"]')
      await orphan.waitFor()
      assert.match(await orphan.innerText(), /02\.01 Разработка котлована[\s\S]*этапов: 1 \(ДЕМО-01 · ООО «Демо-Монолит»: Разработка грунта котлована\)/)
      const load = primary(page, 'Загрузить редакцию')
      assert.equal(await load.isDisabled(), true)
      await orphan.getByRole('combobox').selectOption({ label: 'Строка пропала (этапы останутся без строки)' })
      assert.equal(await load.isEnabled(), true)
      await load.click()
      const missing = page.locator('[data-missing-stages]')
      await missing.waitFor()
      assert.match(await missing.innerText(), /Этапы, чья строка ДГП пропала \(2\)[\s\S]*ДЕМО-01: Разработка грунта котлована — была строка 02\.01 Разработка котлована/)
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.locator('.gpr-root[data-revision="2"]').waitFor()
      await page.locator('.gpr-filters button', { hasText: 'Требует уточнения' }).click()
      assert.match(await page.locator('.gpr-row--orphan').filter({ hasText: 'Разработка грунта котлована' }).innerText(), /Строка ДГП отсутствует в действующей редакции/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('основание ДС: тот же файл, что в карточке, — выбрать этот документ, копию не создаём; новый ДС создаётся документом карточки; отказ функции документ не откатывает, повтор берёт его же', async () => {
    const { page, errors, close } = await open()
    try {
      const docs0 = await docCount(page)
      const book = editWorkbook(await exportedXlsx(page), { edit: ({ code }) => (code === '02.04' ? { end: '2027-04-12' } : null) })
      await openUpload(page, 'Загрузить новую редакцию', xlsxFile('правка.xlsx', book))
      await nextStep(page)
      await nextStep(page)
      await page.locator('[data-step="basis"]').waitFor()
      const picker = page.locator('[data-picker="basis"]')
      await picker.getByLabel('Приложить новый файл').check()
      await fileInput(page).setInputFiles(pdfFile('ДС дубль.pdf', 'ds1'))
      const dup = picker.locator('[data-dup="doc"]')
      await dup.waitFor()
      assert.match(await dup.innerText(), /Такой файл уже есть в документе «ДС № 1 от 10\.02\.2027»\. Выбрать этот документ/)
      assert.match(await page.locator('[data-problem]').innerText(), /копию не создаём/)
      assert.equal(await primary(page, 'Далее').isDisabled(), true)
      await dup.getByRole('button', { name: 'Выбрать этот документ' }).click()
      assert.equal(await page.getByLabel('ДС из документов карточки').inputValue(), 'od-ds1', 'выбран существующий документ')
      assert.equal(await docCount(page), docs0)

      // Новый ДС: номер и дата обязательны.
      await picker.getByLabel('Приложить новый файл').check()
      await fileInput(page).setInputFiles(pdfFile('ДС 2.pdf', 'ds2'))
      await page.waitForFunction(() => !document.querySelector('[data-picker="basis"] p[role="status"]'))
      assert.match(await page.locator('[data-problem]').innerText(), /Укажите номер ДС/)
      await picker.getByLabel('№ ДС *').fill('2')
      assert.match(await page.locator('[data-problem]').innerText(), /Укажите дату ДС/)
      await picker.getByLabel('Дата ДС *').fill('2027-03-01')
      await nextStep(page)
      await page.locator('[data-step="match"]').waitFor()
      assert.equal(await docCount(page), docs0, 'документ создаётся только при загрузке редакции')
      // Функция откажет (график успел измениться): ДС уже лежит в «Документах», график не изменён.
      await page.evaluate(() => { window.__gprFail = 'stale_revision' })
      await primary(page, 'Загрузить редакцию').click()
      const error = page.locator('[data-error]')
      await error.waitFor()
      assert.equal(await error.innerText(), 'График изменён другим сотрудником — обновите вкладку. ДС добавлен в «Документы», график не изменён.')
      assert.equal(await docCount(page), docs0 + 1)
      const created = (await dbRows(page, 'object_documents')).find((d) => d.document_number === '2')
      assert.equal(created.document_type, 'additional_agreement')
      assert.equal(created.document_date, '2027-03-01')
      assert.equal(created.name, 'ДС № 2')
      assert.equal(created.parent_document_id, null)
      assert.ok(created.signed_s3_document_id && created.order_number > 0)
      assert.equal(await page.evaluate(() => window.__fakeDb.gpr_revisions.length), 1)
      // Повтор: второго ДС не создаётся, редакция записана с основанием — этим ДС.
      await primary(page, 'Загрузить редакцию').click()
      await page.locator('[data-result="done"]').waitFor()
      assert.equal(await docCount(page), docs0 + 1, 'повтор взял созданный ДС, а не создал второй')
      const rev2 = (await dbRows(page, 'gpr_revisions')).find((r) => r.status === 'active')
      assert.equal(rev2.basis_document_id, created.id)
      assert.equal(rev2.basis_label, 'ДС № 2 от 01.03.2027')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новый ДС после отказа: другой файл и другой номер — второй документ, и основанием уходит он, а не прежний; файл подписан у документа, который не ДС — копия разрешена', async () => {
    const { page, errors, close } = await open()
    try {
      const docs0 = await docCount(page)
      const book = editWorkbook(await exportedXlsx(page), { edit: ({ code }) => (code === '02.04' ? { end: '2027-04-12' } : null) })
      await openUpload(page, 'Загрузить новую редакцию', xlsxFile('правка.xlsx', book))
      await nextStep(page)
      await nextStep(page)
      const picker = page.locator('[data-picker="basis"]')
      await picker.getByLabel('Приложить новый файл').check()
      // Тот же файл у приложения к ДГП (не ДС): выбрать его основанием нельзя, но и копию не запрещаем.
      await fileInput(page).setInputFiles(pdfFile('Приложение 3 копия.pdf', 'app'))
      const notDs = picker.locator('[data-dup="other"]')
      await notDs.waitFor()
      assert.match(await notDs.innerText(), /Такой файл уже есть в «Приложение № 3\. График строительных работ Прил\. 3» \(это не ДС\)\. Можно загрузить копию\./)
      assert.equal(await picker.locator('[data-dup="doc"]').count(), 0, '«Выбрать этот документ» не предлагается: это не ДС')
      assert.match(await page.locator('[data-problem]').innerText(), /Укажите номер ДС/, 'копия разрешена, не хватает реквизитов')
      await fileInput(page).setInputFiles(pdfFile('ДС 2.pdf', 'ds-a'))
      await page.waitForFunction(() => document.querySelector('[data-picker="basis"] [data-dup]') === null)
      await picker.getByLabel('№ ДС *').fill('2')
      await picker.getByLabel('Дата ДС *').fill('2027-03-01')
      await nextStep(page)
      await page.locator('[data-step="match"]').waitFor()
      await page.evaluate(() => { window.__gprFail = 'stages_changed' })
      await primary(page, 'Загрузить редакцию').click()
      assert.equal(await page.locator('[data-error]').innerText(), 'Этапы изменены, проверьте сопоставление заново. ДС добавлен в «Документы», график не изменён.')
      assert.equal(await docCount(page), docs0 + 1)
      // Назад к ДС: выбран созданный; приложили другой файл с другим номером — создаётся второй ДС.
      await page.locator('.gpr-modal').getByRole('button', { name: 'Назад' }).click()
      assert.equal(await page.getByLabel('ДС из документов карточки').inputValue() !== '', true, 'после отказа выбран созданный ДС')
      await picker.getByLabel('Приложить новый файл').check()
      await fileInput(page).setInputFiles(pdfFile('ДС 3.pdf', 'ds-b'))
      await page.waitForFunction(() => document.querySelector('[data-picker="basis"] [data-dup]') === null)
      await picker.getByLabel('№ ДС *').fill('3')
      await picker.getByLabel('Дата ДС *').fill('2027-03-05')
      await nextStep(page)
      await page.locator('[data-step="match"]').waitFor()
      await primary(page, 'Загрузить редакцию').click()
      await page.locator('[data-result="done"]').waitFor()
      assert.equal(await docCount(page), docs0 + 2, 'создан второй ДС — не взят прежний')
      const docsNow = await dbRows(page, 'object_documents')
      const first = docsNow.find((d) => d.document_number === '2')
      const second = docsNow.find((d) => d.document_number === '3')
      const finals = (await rpcCalls(page, 'gpr_import')).filter((a) => a.p_basis)
      assert.deepEqual(finals.map((a) => a.p_basis.document_id), [first.id, second.id], 'при отказе ушёл первый ДС, при повторе — второй')
      assert.equal((await dbRows(page, 'gpr_revisions')).find((r) => r.status === 'active').basis_label, 'ДС № 3 от 05.03.2027')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('документ, созданный во вкладке «ГПР», сразу виден в «Документах» — и при отказе функции графика, без перезагрузки страницы', async () => {
    const { page, errors, close } = await open()
    try {
      await editBar(page).getByRole('button', { name: 'Изменить сроки по ДС' }).click()
      const dlg = page.locator('.gpr-revise')
      await dlg.getByLabel('Найти строку (код, № п/п, наименование)').fill('02.04')
      await dlg.getByRole('button', { name: 'Править' }).first().click()
      await dlg.locator('[data-row="a3-10"]').getByLabel('Окончание').fill('2027-04-10')
      await dlg.locator('[data-picker="basis"]').getByLabel('Приложить новый файл').check()
      await fileInput(page).setInputFiles(pdfFile('ДС 5.pdf', 'ds5'))
      await page.waitForFunction(() => document.querySelector('[data-picker="basis"] [data-dup]') === null)
      await dlg.getByLabel('№ ДС *').fill('5')
      await dlg.getByLabel('Дата ДС *').fill('2027-03-10')
      await page.evaluate(() => { window.__gprFail = 'stale_revision' })
      await primary(page, 'Изменить сроки').click()
      assert.equal(await dlg.locator('[data-error]').innerText(), 'График изменён другим сотрудником — обновите вкладку. ДС добавлен в «Документы», график не изменён.')
      await dlg.getByRole('button', { name: 'Отмена' }).click()
      await page.locator('.tabs .tab', { hasText: 'Документы' }).click()
      const row = page.locator('[data-doc-id]', { hasText: 'ДС № 5' }).first()
      await row.waitFor()
      assert.match(await row.innerText(), /ДС № 5/, 'документ виден без перезагрузки страницы')
      const created = (await dbRows(page, 'object_documents')).find((d) => d.document_number === '5')
      assert.equal(await row.getAttribute('data-doc-id'), created.id)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Выгрузка устарела»: Excel, выгруженный до изменения графика коллегой, отклоняется раньше проверки ожидаемой редакции (stale_export)', async () => {
    const { page, errors, close } = await open()
    try {
      const raw = await exportedXlsx(page)
      await page.evaluate(() => window.__gprColleague())
      await openUpload(page, 'Загрузить новую редакцию', xlsxFile('старая-выгрузка.xlsx', editWorkbook(raw, { edit: ({ code }) => (code === '02.04' ? { end: '2027-04-12' } : null) })))
      await nextStep(page)
      await nextStep(page)
      const error = page.locator('[data-error]')
      await error.waitFor()
      assert.equal(await error.innerText(), 'Выгрузка устарела: в графике есть изменения после неё. Выгрузите график заново')
      assert.equal(await page.locator('[data-step="basis"]').count(), 0, 'дальше не идём')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('результат записи неизвестен (504): загруженные файлы не удаляются никогда — ни когда запись прошла, ни когда не дошла; при определённом отказе базы листы убираются', async () => {
    const { page, errors, close } = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      const sheetFiles = async () => (await dbRows(page, 's3_documents')).filter((f) => f.doc_category === 'gpr_sheet')
      const baseIds = new Set((await sheetFiles()).map((f) => f.id))
      const base = baseIds.size
      const unsure = 'Gateway Timeout. Ответ сервера не получен: запись могла пройти. Обновите вкладку и проверьте; загруженные файлы сохранены.'
      await page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      await fileInput(page).setInputFiles(htmlFile('график.html', protoHtml()))
      await page.locator('[data-summary]').waitFor()
      await nextStep(page)
      // Определённый отказ базы: график не записан, загруженные листы убраны.
      await page.evaluate(() => { window.__gprFail = 'stale_revision' })
      await nextStep(page, 'Загрузить график')
      await page.locator('[data-error]').waitFor()
      assert.equal(await page.locator('[data-error]').innerText(), 'График изменён другим сотрудником — обновите вкладку')
      assert.equal((await sheetFiles()).length, base, 'после определённого отказа листы убраны')
      // 504, а записи не было: график не появился, но листы остаются — убирать их по «нет ссылок» нельзя, это могло быть опозданием транзакции.
      await page.evaluate(() => { window.__gprGatewayTimeout = 'unwritten' })
      await nextStep(page, 'Загрузить график')
      await page.waitForFunction(() => document.querySelector('[data-error]')?.textContent.includes('Gateway Timeout'))
      assert.equal(await page.locator('[data-error]').innerText(), unsure)
      assert.equal((await sheetFiles()).length, base + 2, 'листы остались, хотя ссылок на них нет')
      assert.equal((await dbRows(page, 'gpr_revisions')).length, 0)
      assert.equal((await dbRows(page, 'gpr_revision_sheets')).length, 0)
      assert.equal(await page.locator('.gpr-root').getAttribute('data-gpr-state'), 'empty', 'на вкладке графика нет')
      const unbound = new Set((await sheetFiles()).map((f) => f.id).filter((id) => !baseIds.has(id)))
      // Повтор: листы те же, но на загруженные в прошлый раз график не ссылается — это могла быть незавершённая загрузка другой сессии, её не берём: загружаем свои.
      // Запись прошла, а ответ снова потерян.
      await page.waitForFunction(() => window.__fakeDb.s3_documents.filter((f) => f.doc_category === 'gpr_sheet' && !f.sha256).length === 0)
      await page.evaluate(() => { window.__gprGatewayTimeout = true })
      await nextStep(page, 'Загрузить график')
      await page.waitForFunction(() => window.__fakeDb.gpr_revisions.length === 1 && document.querySelector('[data-error]')?.textContent.includes('Gateway Timeout'))
      assert.equal(await page.locator('[data-error]').innerText(), unsure)
      const written = await dbRows(page, 'gpr_revision_sheets')
      assert.equal(written.length, 2)
      assert.equal((await sheetFiles()).length, base + 4, 'прежние неподвязанные листы остались, свежие загружены заново: ни одного файла не удалено')
      const ids = new Set((await sheetFiles()).map((f) => f.id))
      assert.ok(written.every((w) => ids.has(w.s3_document_id) && !unbound.has(w.s3_document_id)), 'листы редакции ссылаются на свои файлы, а не на неподвязанные')
      await page.locator('.gpr-modal').getByRole('button', { name: 'Отмена' }).click()
      await page.locator('.gpr-root[data-gpr-state="ready"]').waitFor()
      assert.equal(await page.locator('.gpr-root').getAttribute('data-revision'), '1', 'вкладка показывает записанную редакцию')
      assert.match(await page.locator('[aria-label="Основания"]').innerText(), /Листы приложения: Лист 139\s+Лист 140/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    // Файл-основание договора: ответ потерян, записи не было — файл остаётся; повтор, запись прошла — оба файла остаются, договор виден.
    const contract = await open({ query: 'gpr=sample&contracts=0' })
    try {
      const contractFiles = async () => (await dbRows(contract.page, 's3_documents')).filter((f) => f.file_name === 'Договор ДЕМО-05.pdf')
      await editBar(contract.page).getByRole('button', { name: 'Добавить договор подряда' }).click()
      const dlg = contractWin(contract.page)
      await dlg.getByLabel('Подрядчик').selectOption({ label: 'ООО «Демо-Кровля»' })
      await dlg.getByLabel('Договор подряда из реестра').selectOption({ label: 'ДЕМО-05 от 06.12.2026' })
      await dlg.getByLabel('Приложить новый файл').check()
      await dlg.getByLabel('Новый файл договора').setInputFiles(pdfFile('Договор ДЕМО-05.pdf', 'ctr5'))
      await contract.page.waitForFunction(() => !document.querySelector('.gpr-contract-dialog [data-dup]'))
      await contract.page.evaluate(() => { window.__gprGatewayTimeout = 'unwritten' })
      await primary(contract.page, 'Сохранить договор').click()
      await dlg.locator('[data-error]').waitFor()
      assert.equal(await dlg.locator('[data-error]').innerText(), 'Gateway Timeout. Ответ сервера не получен: запись могла пройти. Обновите вкладку и проверьте; загруженные файлы сохранены.')
      assert.equal((await contractFiles()).length, 1, 'файл договора остался, хотя договор не записан')
      assert.equal((await dbRows(contract.page, 'gpr_contracts')).length, 0)
      await contract.page.evaluate(() => { window.__gprGatewayTimeout = true })
      await primary(contract.page, 'Сохранить договор').click()
      await contract.page.waitForFunction(() => window.__fakeDb.gpr_contracts.length === 1)
      assert.equal((await contractFiles()).length, 2, 'оба загруженных файла остались')
      const saved = (await dbRows(contract.page, 'gpr_contracts')).find((c) => c.contract_id === 'reg-new-5')
      assert.ok((await contractFiles()).some((f) => f.id === saved.basis_s3_document_id))
      await contract.page.locator('[data-gpr-contract]').waitFor()
      assert.deepEqual(contract.errors, [])
    } finally {
      await contract.close()
    }
  })

  it('листы по sha256: лист, на который не ссылается ни одна редакция (чужая незавершённая загрузка), не переиспользуется; привязанный к редакции — переиспользуется', async () => {
    const pages = { 139: PNG_BASE64, 140: PNG_BASE64 } // те же байты, что у листов стенда (файлы объекта gpr_sheet)
    const sheetFiles = (page) => dbRows(page, 's3_documents').then((rows) => rows.filter((f) => f.doc_category === 'gpr_sheet'))
    // В графике листов нет: файлы стенда лежат сами по себе, как загрузка другой сессии, у которой gpr_import ещё идёт.
    const lone = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      const before = await sheetFiles(lone.page)
      await lone.page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      await fileInput(lone.page).setInputFiles(htmlFile('график.html', protoHtml(baseline(), pages)))
      await lone.page.locator('[data-summary]').waitFor()
      await nextStep(lone.page)
      await nextStep(lone.page, 'Загрузить график')
      await lone.page.locator('[data-result="done"]').waitFor()
      assert.match(await lone.page.locator('[data-result="done"]').innerText(), /Листы: загружено 2, уже были среди листов ГПР объекта 0/)
      assert.equal((await sheetFiles(lone.page)).length, before.length + 2, 'неподвязанные файлы не взяты — загружены свои')
      const refs = (await dbRows(lone.page, 'gpr_revision_sheets')).map((x) => x.s3_document_id)
      assert.equal(refs.some((id) => before.some((f) => f.id === id)), false, 'на чужие незавершённые файлы редакция не ссылается')
      assert.deepEqual(lone.errors, [])
    } finally {
      await lone.close()
    }
    // Те же файлы, но на них ссылается прежняя редакция (листы 139 и 140 у редакции № 1): берутся они.
    const bound = await open({ query: 'gpr=history&contracts=0' })
    try {
      const before = await sheetFiles(bound.page)
      await openUpload(bound.page, 'Загрузить новую редакцию', htmlFile('график.html', protoHtml(baseline(), pages)))
      await nextStep(bound.page)
      await nextStep(bound.page)
      await bound.page.getByLabel('ДС из документов карточки').selectOption('od-ds1')
      await nextStep(bound.page)
      await bound.page.locator('[data-step="match"]').waitFor()
      await primary(bound.page, 'Загрузить редакцию').click()
      await bound.page.locator('[data-result="done"]').waitFor()
      assert.match(await bound.page.locator('[data-result="done"]').innerText(), /Листы: загружено 0, уже были среди листов ГПР объекта 2/)
      assert.equal((await sheetFiles(bound.page)).length, before.length, 'новых файлов листов нет')
      const active = (await dbRows(bound.page, 'gpr_revisions')).find((r) => r.status === 'active')
      const refs = (await dbRows(bound.page, 'gpr_revision_sheets')).filter((x) => x.revision_id === active.id).map((x) => x.s3_document_id)
      assert.equal(refs.length, 2)
      assert.ok(refs.every((id) => ['f-sh139', 'f-sh140'].includes(id)), 'листы новой редакции — файлы, на которые уже ссылалась прежняя')
      assert.deepEqual(bound.errors, [])
    } finally {
      await bound.close()
    }
  })

  it('листы того же прототипа в новой редакции не множатся: тот же лист (sha256) среди листов ГПР объекта берётся из объекта', async () => {
    const { page, errors, close } = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      const sheetFiles = async () => (await dbRows(page, 's3_documents')).filter((f) => f.doc_category === 'gpr_sheet')
      await page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      await fileInput(page).setInputFiles(htmlFile('график.html', protoHtml()))
      await page.locator('[data-summary]').waitFor()
      await nextStep(page)
      await nextStep(page, 'Загрузить график')
      await page.locator('[data-result="done"]').waitFor()
      assert.match(await page.locator('[data-result="done"]').innerText(), /Листы: загружено 2, уже были среди листов ГПР объекта 0/)
      const after1 = (await sheetFiles()).length
      await page.waitForFunction(() => window.__fakeDb.s3_documents.filter((f) => f.doc_category === 'gpr_sheet' && !f.sha256).length === 0)
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()

      // Новая редакция из того же прототипа с другим сроком: листы те же.
      const changed = baseline()
      changed.works[4].end = '2027-04-20'
      await openUpload(page, 'Загрузить новую редакцию', htmlFile('график-2.html', protoHtml(changed)))
      await nextStep(page)
      await nextStep(page)
      await page.getByLabel('ДС из документов карточки').selectOption('od-ds1')
      await nextStep(page)
      await page.locator('[data-step="match"]').waitFor()
      await primary(page, 'Загрузить редакцию').click()
      await page.locator('[data-result="done"]').waitFor()
      assert.match(await page.locator('[data-result="done"]').innerText(), /Листы: загружено 0, уже были среди листов ГПР объекта 2/)
      assert.equal((await sheetFiles()).length, after1, 'новых файлов листов нет')
      const sheets = await dbRows(page, 'gpr_revision_sheets')
      const byRevision = (id) => sheets.filter((x) => x.revision_id === id).map((x) => x.s3_document_id).sort()
      const [r1, r2] = (await dbRows(page, 'gpr_revisions')).sort((a, b) => a.revision_no - b.revision_no)
      assert.deepEqual(byRevision(r2.id), byRevision(r1.id), 'у редакций № 1 и № 2 листы — одни и те же файлы объекта')
      assert.equal(byRevision(r2.id).length, 2)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('документ с листами: новый файл — приложение к ДГП в «Документах» (нумерация «первая страница = N»); повтор файла объекта в другом месте — сообщение и копия разрешена', async () => {
    const { page, errors, close } = await open({ query: 'gpr=empty', state: 'empty' })
    try {
      await page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      await fileInput(page).setInputFiles(htmlFile('график.html', protoHtml()))
      await page.locator('[data-summary]').waitFor()
      await nextStep(page)
      const picker = page.locator('[data-picker="sheets"]')
      await picker.getByLabel('Приложить новый файл').check()
      assert.match(await picker.innerText(), /в «Документах» появится: приложение к «Договор генерального подряда № ДГП-ДЕМО-1 от 01\.09\.2026»/)
      // Файл, уже лежащий среди листов ГПР: сообщение, копию загрузить можно.
      await picker.locator('input[type="file"]').setInputFiles({ name: 'лист-139.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BASE64, 'base64') })
      const other = picker.locator('[data-dup="other"]')
      await other.waitFor()
      assert.match(await other.innerText(), /Такой файл уже есть в листах ГПР\. Можно загрузить копию\./)
      assert.match(await page.locator('[data-problem]').innerText(), /Укажите номер приложения/, 'копия разрешена, но не хватает номера')
      await picker.locator('input[type="file"]').setInputFiles(pdfFile('Приложение 4.pdf', 'app4'))
      await page.waitForFunction(() => document.querySelector('[data-picker="sheets"] [data-dup]') === null)
      await picker.getByLabel('№ приложения').fill('Прил. 4')
      assert.equal(await picker.getByLabel('Отдельный файл приложения — первая страница = N').isChecked(), false)
      await picker.getByLabel('Отдельный файл приложения — первая страница = N').check()
      assert.equal(await picker.getByLabel('N (лист, с которого начинается файл)').inputValue(), '139', 'по умолчанию — наименьший лист графика')
      await picker.getByLabel('N (лист, с которого начинается файл)').fill('')
      assert.match(await page.locator('[data-problem]').innerText(), /Первая страница файла — целое число от 1/)
      await picker.getByLabel('N (лист, с которого начинается файл)').fill('139')
      const docs0 = await docCount(page)
      const files0 = (await dbRows(page, 's3_documents')).length
      await nextStep(page, 'Загрузить график')
      await page.locator('[data-result="done"]').waitFor()
      assert.equal(await docCount(page), docs0 + 1)
      const doc = (await dbRows(page, 'object_documents')).find((d) => d.document_number === 'Прил. 4')
      assert.equal(doc.document_type, 'attachment')
      assert.equal(doc.parent_document_id, 'od-dgp', 'приложение к ДГП карточки')
      const [rev] = await dbRows(page, 'gpr_revisions')
      assert.equal(rev.source_document_id, doc.id)
      assert.equal(rev.sheet_mode, 'offset')
      assert.equal(rev.first_page, 139)
      assert.equal((await dbRows(page, 's3_documents')).length, files0 + 1, 'загружен один файл — документ; листы файлами не создавались')
      assert.equal((await dbRows(page, 'gpr_revision_sheets')).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Изменить сроки по ДС»: поиск строки, правка дат, ДС карточки → новая редакция; двойной щелчок отправляет один запрос', async () => {
    const { page, errors, close } = await open()
    try {
      await editBar(page).getByRole('button', { name: 'Изменить сроки по ДС' }).click()
      const dlg = page.locator('.gpr-revise')
      assert.equal(await primary(page, 'Изменить сроки').isDisabled(), true)
      assert.match(await dlg.locator('[data-problem]').innerText(), /Измените срок хотя бы у одной строки/)
      await dlg.getByLabel('Найти строку (код, № п/п, наименование)').fill('02.04')
      await dlg.getByRole('button', { name: 'Править' }).first().click()
      const row = dlg.locator('[data-row="a3-10"]')
      assert.equal(await row.getByLabel('Окончание').inputValue(), '2027-04-15')
      await row.getByLabel('Окончание').fill('2027-04-10')
      assert.match(await dlg.locator('[data-problem]').innerText(), /Выберите ДС из документов карточки/)
      await dlg.getByLabel('ДС из документов карточки').selectOption('od-ds1')
      assert.equal(await primary(page, 'Изменить сроки').isEnabled(), true)
      await page.evaluate(() => { const b = [...document.querySelectorAll('.gpr-revise .gpr-btn--primary')][0]; b.click(); b.click() })
      await dlg.locator('[data-result="done"]').waitFor()
      assert.match(await dlg.locator('[data-result="done"]').innerText(), /Сроки изменены\. Редакция № 2: изменено строк — 1, всего строк — 31/)
      assert.equal((await page.evaluate(() => window.__gprWrites.filter((n) => n === 'gpr_revise').length)), 1, 'один запрос при двойном щелчке')
      const [args] = await rpcCalls(page, 'gpr_revise')
      assert.deepEqual(args.p_changes, [{ row_key: 'a3-10', start: '2027-01-04', end: '2027-04-10' }])
      assert.deepEqual(args.p_basis, { document_id: 'od-ds1' })
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.locator('.gpr-root[data-revision="2"]').waitFor()
      await search(page, '02.04')
      assert.match(await page.locator('.gpr-row--work[data-row="a3-10"]').innerText(), /04\.01\.2027 — 10\.04\.2027/)
      assert.equal(await page.locator('.gpr-row--stage[data-stage="gs-1"] .gpr-bar-label').innerText(), 'Окончание позже на 12 дней')
      await workName(page, 'Демонтаж ограждения котлована').click()
      assert.match(await dialog(page).innerText(), /Сроки изменены ДС № 1 от 10\.02\.2027/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Сменить документ листов»: документ карточки и «первая страница = N» → «Открыть лист» ведёт на нужную страницу; листы файлами; отказы показываются текстом', async () => {
    const { page, errors, close } = await open({ query: 'gpr=sample&src=deleted' })
    try {
      await editBar(page).getByRole('button', { name: 'Сменить документ листов' }).click()
      const dlg = page.locator('.gpr-sheet-source')
      const picker = dlg.locator('[data-picker="sheets"]')
      assert.match(await dlg.locator('[data-problem]').innerText(), /Выберите документ карточки/)
      await picker.getByLabel('Документ карточки с листами').selectOption('od-dgp')
      await picker.getByLabel('Отдельный файл приложения — первая страница = N').check()
      await picker.getByLabel('N (лист, с которого начинается файл)').fill('138')
      await page.evaluate(() => { window.__gprFail = 'stale_revision' })
      await primary(page, 'Сохранить источник').click()
      assert.equal(await dlg.locator('[data-error]').innerText(), 'График изменён другим сотрудником — обновите вкладку')
      await primary(page, 'Сохранить источник').click()
      await dlg.locator('[data-result="done"]').waitFor()
      assert.match(await dlg.locator('[data-result="done"]').innerText(), /Источник листов обновлён\. Строк, которых это касается: 31/)
      const [args] = (await rpcCalls(page, 'gpr_source_set')).slice(-1)
      assert.deepEqual([args.p_source.source_document_id, args.p_source.sheet_mode, args.p_source.first_page], ['od-dgp', 'offset', 138])
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.locator('[aria-label="Основания"] .gpr-link', { hasText: 'Договор генерального подряда' }).waitFor()
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      await dialog(page).getByRole('button', { name: 'Открыть лист 140' }).waitFor()
      await page.waitForFunction(() => !document.querySelector('.gpr-modal button[aria-busy="true"]'))
      await dialog(page).getByRole('button', { name: 'Открыть лист 140' }).click()
      assert.match(await page.getAttribute('.s3-doc-modal-frame', 'src'), /#page=3$/, 'файл начинается с листа 138: лист 140 — страница 3')
      await page.locator('.s3-doc-modal-close').click()
      await page.keyboard.press('Escape')

      // Листы файлами (по одному на лист): номер листа — из имени файла.
      await editBar(page).getByRole('button', { name: 'Сменить документ листов' }).click()
      await picker.getByLabel('Листы файлами').check()
      await dlg.locator('input[type="file"]').setInputFiles([
        { name: 'лист-139.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BASE64, 'base64') },
        { name: 'лист-140.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BASE64, 'base64') },
      ])
      assert.equal(await dlg.getByLabel('Номер листа для файла лист-139.png').inputValue(), '139')
      await dlg.getByLabel('Номер листа для файла лист-140.png').fill('139')
      assert.match(await dlg.locator('[data-problem]').innerText(), /Номера листов не должны повторяться/)
      await dlg.getByLabel('Номер листа для файла лист-140.png').fill('140')
      await primary(page, 'Сохранить источник').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const [saved] = (await rpcCalls(page, 'gpr_source_set')).slice(-1)
      assert.equal(saved.p_source.source_document_id, null)
      assert.deepEqual(saved.p_source.sheets.map((s) => s.page), [139, 140])
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      await page.locator('[aria-label="Основания"] .gpr-link--sheet', { hasText: 'Лист 139' }).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Сменить документ листов» при листах прежней редакции: выбор редакции (target_revision_id)', async () => {
    const { page, errors, close } = await open({ query: 'gpr=history' })
    try {
      await editBar(page).getByRole('button', { name: 'Сменить документ листов' }).click()
      const dlg = page.locator('.gpr-sheet-source')
      const target = dlg.getByLabel('Какие листы менять')
      assert.deepEqual(await target.locator('option').allInnerTexts(), ['Редакция № 2 (действующая) — строк: 0', 'Редакция № 1 — строк: 31'])
      await target.selectOption('gr-1')
      await dlg.getByLabel('Документ карточки с листами').selectOption('od-dgp')
      await primary(page, 'Сохранить источник').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const [args] = await rpcCalls(page, 'gpr_source_set')
      assert.equal(args.p_source.target_revision_id, 'gr-1')
      assert.match(await dlg.locator('[data-result="done"]').innerText(), /Строк, которых это касается: 31/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Удалить график»: подтверждение с числами; отказ базы (только администратор) показывается в окне; после удаления — «График ДГП не добавлен»', async () => {
    const { page, errors, close } = await open()
    try {
      await editBar(page).getByRole('button', { name: 'Удалить график' }).click()
      const dlg = page.locator('.gpr-modal[role="dialog"]')
      assert.match(await dlg.innerText(), /редакций — 1, договоров подряда с этапами — 4/)
      assert.match(await dlg.innerText(), /Документы карточки, файлы и договоры реестра не удаляются/)
      await page.evaluate(() => { window.__gprFail = 'admin_only' })
      await dlg.getByRole('button', { name: 'Удалить график', exact: true }).click()
      assert.equal(await dlg.locator('[data-error]').innerText(), 'Удалить график с несколькими редакциями или договорами подряда может только администратор')
      await page.evaluate(() => { const b = [...document.querySelectorAll('.gpr-modal .gpr-btn--danger')][0]; b.click(); b.click() })
      await page.locator('.gpr-root[data-gpr-state="empty"]').waitFor()
      assert.equal(await dlg.count(), 0, 'окно закрылось')
      assert.equal(await page.evaluate(() => window.__gprWrites.filter((n) => n === 'gpr_delete').length), 2, 'отказ и один успешный запрос (двойной щелчок — один)')
      assert.deepEqual(await page.evaluate(() => ['gpr_revisions', 'gpr_rows', 'gpr_contracts', 'gpr_stages'].map((t) => window.__fakeDb[t].length)), [0, 0, 0, 0])
      assert.equal(await page.getByRole('button', { name: 'Добавить график ДГП' }).count(), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон 390: окна правки — на весь экран, без прокрутки страницы вбок', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 844 } })
    try {
      await openUpload(page, 'Загрузить новую редакцию', htmlFile('график.html', protoHtml()))
      const box = await page.locator('.gpr-modal[role="dialog"]').boundingBox()
      assert.ok(box.width <= 390 && box.width >= 380, `окно загрузки на весь экран: ${box.width}`)
      assert.ok(box.height >= 800, `и на всю высоту: ${box.height}`)
      const fits = await page.evaluate(() => {
        const body = document.querySelector('.gpr-modal-body')
        return { doc: document.documentElement.scrollWidth, body: body.scrollWidth, client: body.clientWidth }
      })
      assert.ok(fits.doc <= 390, `страница шире окна: ${fits.doc}`)
      assert.ok(fits.body <= fits.client + 1, `содержимое окна шире экрана: ${fits.body} > ${fits.client}`)
      await nextStep(page)
      assert.ok((await page.evaluate(() => document.querySelector('.gpr-modal-body').scrollWidth <= document.querySelector('.gpr-modal-body').clientWidth + 1)))
      await page.locator('.gpr-modal').getByRole('button', { name: 'Отмена' }).click()
      await editBar(page).getByRole('button', { name: 'Изменить сроки по ДС' }).click()
      assert.ok((await page.locator('.gpr-modal[role="dialog"]').boundingBox()).width <= 390)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('двойной щелчок «Загрузить график» отправляет один запрос; на время запроса окно не закрывается', async () => {
    const { page, errors, close } = await open({ query: 'gpr=empty&latency=300', state: 'empty' })
    try {
      await page.getByRole('button', { name: 'Добавить график ДГП' }).click()
      await fileInput(page).setInputFiles(htmlFile('график.html', protoHtml()))
      await page.locator('[data-summary]').waitFor()
      await nextStep(page)
      await page.locator('.gpr-modal').getByLabel('Без листов').check()
      await page.evaluate(() => { const b = [...document.querySelectorAll('.gpr-modal .gpr-btn--primary')][0]; b.click(); b.click() })
      await page.waitForFunction(() => document.querySelector('.gpr-modal[aria-busy="true"]'))
      assert.equal(await page.locator('.gpr-modal-head button').isDisabled(), true, '✕ отключена на время запроса')
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('.gpr-modal').count(), 1, 'Escape окно не закрыл')
      await page.locator('[data-result="done"]').waitFor()
      assert.equal(await page.evaluate(() => window.__gprWrites.filter((n) => n === 'gpr_import').length), 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ———— Договоры подряда (этап 3в) ————
  const contractWin = (page) => page.locator('.gpr-contract-dialog')
  // Выбрать строку ДГП для этапа i (с 1) поиском по тексту.
  async function pickRow(page, i, query, label) {
    await contractWin(page).getByRole('button', { name: new RegExp(`Выбрать строку ДГП для этапа ${i}|Другая строка`) }).first().click()
    await contractWin(page).getByLabel(`Найти строку ДГП для этапа ${i}`).fill(query)
    await contractWin(page).locator('[aria-label="Строки ДГП"] .gpr-link', { hasText: label }).first().click()
  }

  it('«Добавить договор подряда»: в списке только договоры реестра этого объекта (подряда, не удалённые, не в графике); ДЕМО-01 с этапом на 02.04 до 22.04.2027 → на шкале «Окончание позже на 7 дней»', async () => {
    const { page, errors, close } = await open({ query: 'gpr=sample&contracts=0' })
    try {
      assert.equal(await page.locator('.gpr-contract').count(), 0)
      await editBar(page).getByRole('button', { name: 'Добавить договор подряда' }).click()
      const dlg = contractWin(page)
      assert.equal(await primary(page, 'Сохранить договор').isDisabled(), true)
      assert.match(await dlg.locator('[data-problem]').innerText(), /Выберите договор из реестра/)
      const cp = dlg.getByLabel('Подрядчик')
      assert.deepEqual(await cp.locator('option').allInnerTexts(), [
        'Выберите подрядчика…', 'ООО «Демо-Кровля»', 'ООО «Демо-Монолит»', 'ООО «Демо-Отделка»',
      ], 'подрядчики договоров этого объекта: ДЕМО-02 удалён, ДЕМО-03 — другого объекта, ДС и чужие не в счёт')
      await cp.selectOption({ label: 'ООО «Демо-Кровля»' })
      assert.deepEqual(await dlg.getByLabel('Договор подряда из реестра').locator('option').allInnerTexts(), ['Выберите договор…', 'ДЕМО-05 от 06.12.2026'], 'ни договора-ДС, ни удалённого, ни чужого объекта')
      await cp.selectOption({ label: 'ООО «Демо-Монолит»' })
      await dlg.getByLabel('Договор подряда из реестра').selectOption({ label: 'ДЕМО-01 от 20.11.2026' })
      await dlg.getByRole('button', { name: 'Добавить этап' }).click()
      assert.match(await dlg.locator('[data-problem]').innerText(), /Этап 1: Укажите наименование этапа/)
      await dlg.getByLabel('Наименование этапа 1').fill('Демонтаж ограждения (этап 1)')
      await dlg.getByLabel('Начало этапа 1').fill('2027-01-11')
      await dlg.getByLabel('Окончание этапа 1').fill('2027-01-05')
      assert.match(await dlg.locator('[data-problem]').innerText(), /Этап 1: Окончание раньше начала/)
      await dlg.getByLabel('Окончание этапа 1').fill('2027-04-22')
      assert.match(await dlg.locator('[data-problem]').innerText(), /Этап 1: Выберите строку ДГП/)
      await pickRow(page, 1, '02.04', 'Демонтаж ограждения котлована')
      assert.equal(await primary(page, 'Сохранить договор').isEnabled(), true)
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      assert.match(await dlg.locator('[data-result="done"]').innerText(), /Договор сохранён\. Договор № ДЕМО-01: этапов — 1/)
      const [args] = await rpcCalls(page, 'gpr_contract_save')
      assert.deepEqual([args.p_id, args.p_expected_version, args.p_contract.contract_id], [null, null, 'reg-gc-1'])
      assert.deepEqual(args.p_stages, [{ name: 'Демонтаж ограждения (этап 1)', start: '2027-01-11', end: '2027-04-22', row_key: 'a3-10', sort: 1 }])
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      const card = page.locator('.gpr-contract')
      await card.waitFor()
      assert.match(await card.locator('h4').innerText(), /^Договор № ДЕМО-01 от 20\.11\.2026$/)
      assert.match(await card.innerText(), /ООО «Демо-Монолит»/)
      await search(page, '02.04')
      assert.equal(await page.locator('.gpr-row--stage .gpr-bar-label').innerText(), 'Окончание позже на 7 дней', 'на шкале — отклонение ДЕМО-01')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('редактор: договор уже в графике — недоступен; договор удалён из реестра — меняются этапы, договор не меняется; нет права «Договоры» — подсказка и без файлов договоров', async () => {
    const taken = await open()
    try {
      await taken.page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const dlg = contractWin(taken.page)
      assert.equal(await dlg.getByLabel('Подрядчик').inputValue(), 'cpg-4', 'подрядчик и договор записи подставлены')
      assert.equal(await dlg.getByLabel('Договор подряда из реестра').inputValue(), 'reg-gc-4')
      await dlg.getByLabel('Подрядчик').selectOption({ label: 'ООО «Демо-Монолит»' })
      assert.deepEqual(await dlg.getByLabel('Договор подряда из реестра').locator('option').allInnerTexts(), ['Выберите договор…', 'ДЕМО-01 от 20.11.2026 — уже в графике'])
      assert.equal(await dlg.getByLabel('Договор подряда из реестра').locator('option[disabled]').count(), 1)
      assert.deepEqual(taken.errors, [])
    } finally {
      await taken.close()
    }

    const gone = await open()
    try {
      await gone.page.locator('[data-gpr-contract="gc-2"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const dlg = contractWin(gone.page)
      assert.match(await dlg.locator('[data-section="contract"]').innerText(), /Договор № ДЕМО-02 от 01\.12\.2026 · АО «Демо-Фундамент»[\s\S]*Договор удалён из реестра[\s\S]*правятся этапы и основание/)
      assert.equal(await dlg.getByLabel('Подрядчик').count(), 0, 'договор записи не меняется')
      assert.equal(await dlg.locator('[data-stage-edit]').count(), 4)
      await dlg.getByLabel('Окончание этапа 3').fill('2027-06-25')
      await primary(gone.page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const [args] = await rpcCalls(gone.page, 'gpr_contract_save')
      assert.equal('contract_id' in args.p_contract, false, 'договор не менялся: ключа нет')
      assert.equal('basis_document_id' in args.p_contract, false, 'основание «оставить как есть»: ключей нет')
      assert.equal(args.p_expected_version, 1)
      assert.deepEqual(args.p_stages.map((s) => s.sort), [1, 2, 3, 4])
      assert.equal(args.p_stages[2].end, '2027-06-25')
      assert.deepEqual(gone.errors, [])
    } finally {
      await gone.close()
    }

    const noRight = await open({ query: 'gpr=sample&contracts=0&noView=contracts&noEdit=contracts' })
    try {
      await editBar(noRight.page).getByRole('button', { name: 'Добавить договор подряда' }).click()
      const dlg = contractWin(noRight.page)
      assert.match(await dlg.locator('[data-hint="contracts"]').innerText(), /Выбрать договор из реестра может сотрудник с правом просмотра «Договоров»/)
      assert.equal(await dlg.getByLabel('Подрядчик').count(), 0, 'выбор недоступен')
      assert.equal(await primary(noRight.page, 'Сохранить договор').isDisabled(), true)
      assert.match(await dlg.locator('[data-hint="files"]').innerText(), /доступны документы карточки/)
      assert.equal(await dlg.getByLabel('Файл этого договора').count(), 0)
      await dlg.getByLabel('Документ карточки', { exact: true }).check()
      assert.equal(await dlg.getByLabel('Документ карточки в основании').locator('option').count() > 1, true)
      assert.deepEqual(noRight.errors, [])
    } finally {
      await noRight.close()
    }
  })

  it('основание договора: файл этого договора — выбор и новый файл со сверкой повторов среди файлов договора; примечание; отказ contract_taken — текстом', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const dlg = contractWin(page)
      assert.match(await dlg.locator('[data-section="basis"]').innerText(), /Оставить как есть: Договор ДЕМО-04\.pdf/)
      await dlg.getByLabel('Приложить новый файл').check()
      await dlg.getByLabel('Новый файл договора').setInputFiles(pdfFile('Договор ДЕМО-04.pdf', 'ctr'))
      const dup = dlg.locator('[data-dup="contract"]')
      await dup.waitFor()
      assert.match(await dup.innerText(), /Такой файл уже есть среди файлов этого договора: «Договор ДЕМО-04\.pdf»/)
      assert.equal(await primary(page, 'Сохранить договор').isDisabled(), true)
      await dup.getByRole('button', { name: 'Выбрать этот файл' }).click()
      assert.equal(await dlg.getByLabel('Файл договора в основании').inputValue(), 'f-ctr')
      await dlg.getByLabel('Примечание к основанию').fill('Скан подписанного договора')
      await page.evaluate(() => { window.__gprFail = 'contract_taken' })
      await primary(page, 'Сохранить договор').click()
      assert.equal(await dlg.locator('[data-error]').innerText(), 'Этот договор уже есть в графике объекта')
      await page.evaluate(() => { const b = [...document.querySelectorAll('.gpr-contract-dialog .gpr-btn--primary')][0]; b.click(); b.click() })
      await dlg.locator('[data-result="done"]').waitFor()
      assert.equal(await page.evaluate(() => window.__gprWrites.filter((n) => n === 'gpr_contract_save').length), 2, 'отказ и один успешный запрос (двойной щелчок — один)')
      const [, ok] = await rpcCalls(page, 'gpr_contract_save')
      assert.deepEqual([ok.p_contract.basis_s3_document_id, ok.p_contract.basis_document_id, ok.p_contract.basis_note], ['f-ctr', null, 'Скан подписанного договора'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('договор изменили или удалили, пока окно было открыто: «закройте окно и откройте заново», «Сохранить» отключена; удалили — «Договор удалён другим сотрудником»', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const dlg = contractWin(page)
      await dlg.getByLabel('Примечание к основанию').fill('Правка')
      await page.evaluate(() => { window.__fakeDb.gpr_contracts.find((c) => c.id === 'gc-4').row_version += 1 })
      await primary(page, 'Сохранить договор').click()
      const text = 'Договор изменён другим сотрудником: закройте окно и откройте договор заново (ваши правки не сохранены)'
      assert.equal(await dlg.locator('[data-error]').innerText(), text)
      await page.waitForFunction(() => document.querySelector('.gpr-contract-dialog .gpr-btn--primary').disabled)
      assert.match(await dlg.locator('[data-problem]').innerText(), /Договор изменён другим сотрудником: закройте окно/)
      // Вкладка перечитана, но повтор в этом окне не проходит; новое открытие берёт свежую версию.
      await page.waitForFunction(() => window.__supabaseStats.requests.filter((r) => r.table === 'gpr_contracts').length > 1)
      await dlg.getByRole('button', { name: 'Отмена' }).click()
      await page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      await dlg.getByLabel('Примечание к основанию').fill('Правка после перечитывания')
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      assert.equal((await rpcCalls(page, 'gpr_contract_save')).at(-1).p_expected_version, 2)
      await dlg.getByRole('button', { name: 'Закрыть', exact: true }).last().click()

      // Коллега удалил договор: окно не исчезает молча.
      await page.locator('[data-gpr-contract="gc-2"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      await page.evaluate(() => { window.__fakeDb.gpr_contracts = window.__fakeDb.gpr_contracts.filter((c) => c.id !== 'gc-2'); window.__gprFail = 'stale_contract' })
      await dlg.getByLabel('Окончание этапа 1').fill('2027-03-24')
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-gone]').waitFor()
      assert.match(await dlg.locator('[data-gone]').innerText(), /Договор удалён другим сотрудником/)
      assert.equal(await primary(page, 'Сохранить договор').isDisabled(), true)
      assert.equal(await contractWin(page).count(), 1, 'окно осталось на экране')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('этап с пропавшей строкой: неизменённый сохраняется, правка срока, наименования или строки без выбора строки редакции заблокирована с понятным текстом (как отказ базы)', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('[data-gpr-contract="gc-3"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const dlg = contractWin(page)
      assert.match(await dlg.locator('[data-stage-edit="1"]').innerText(), /Строки нет в действующей редакции/)
      assert.equal(await primary(page, 'Сохранить договор').isEnabled(), true, 'этап не менялся')
      await dlg.getByLabel('Окончание этапа 1').fill('2028-07-01')
      assert.match(await dlg.locator('[data-problem]').innerText(), /Этап 1: Строки нет в действующей редакции: выберите строку/)
      assert.equal(await primary(page, 'Сохранить договор').isDisabled(), true)
      await dlg.getByLabel('Окончание этапа 1').fill('2028-06-30')
      assert.equal(await primary(page, 'Сохранить договор').isEnabled(), true, 'вернули как было')
      await dlg.getByLabel('Наименование этапа 1').fill('Монтаж фасадной системы (новое)')
      assert.equal(await primary(page, 'Сохранить договор').isDisabled(), true)
      await dlg.getByLabel('Наименование этапа 1').fill('Монтаж фасадной системы')
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const [saved] = await rpcCalls(page, 'gpr_contract_save')
      assert.deepEqual([saved.p_stages[0].row_key, saved.p_stages[0].end], ['a3-gone', '2028-06-30'], 'неизменённый этап ушёл как есть')
      await dlg.getByRole('button', { name: 'Закрыть', exact: true }).last().click()

      // Выбрана строка действующей редакции — этап можно менять.
      await page.locator('[data-gpr-contract="gc-3"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      await dlg.getByLabel('Окончание этапа 1').fill('2028-07-01')
      await pickRow(page, 1, '05.01', 'Монтаж подсистемы')
      assert.equal(await primary(page, 'Сохранить договор').isEnabled(), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('существующий договор: смена подрядчика без выбора договора — «Выберите договор из реестра», в запрос не уходит пустой contract_id', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const dlg = contractWin(page)
      await dlg.getByLabel('Подрядчик').selectOption({ label: 'ООО «Демо-Кровля»' })
      assert.match(await dlg.locator('[data-problem]').innerText(), /Выберите договор из реестра/)
      assert.equal(await primary(page, 'Сохранить договор').isDisabled(), true)
      await dlg.getByLabel('Договор подряда из реестра').selectOption({ label: 'ДЕМО-05 от 06.12.2026' })
      assert.match(await dlg.locator('[data-problem]').innerText(), /Файл-основание принадлежит прежнему договору: выберите основание заново/, 'файл прежнего договора новому не годится')
      await dlg.getByLabel('Без основания').check()
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const [args] = await rpcCalls(page, 'gpr_contract_save')
      assert.equal(args.p_contract.contract_id, 'reg-new-5')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('новый файл-основание — файл этого договора (owner_type = contract), не документ карточки', async () => {
    const { page, errors, close } = await open({ query: 'gpr=sample&contracts=0' })
    try {
      const docs0 = await docCount(page)
      await editBar(page).getByRole('button', { name: 'Добавить договор подряда' }).click()
      const dlg = contractWin(page)
      await dlg.getByLabel('Подрядчик').selectOption({ label: 'ООО «Демо-Кровля»' })
      await dlg.getByLabel('Договор подряда из реестра').selectOption({ label: 'ДЕМО-05 от 06.12.2026' })
      await dlg.getByLabel('Приложить новый файл').check()
      await dlg.getByLabel('Новый файл договора').setInputFiles(pdfFile('Договор ДЕМО-05.pdf', 'ctr5'))
      await page.waitForFunction(() => !document.querySelector('.gpr-contract-dialog [data-dup]'))
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const file = (await dbRows(page, 's3_documents')).find((f) => f.file_name === 'Договор ДЕМО-05.pdf')
      assert.deepEqual([file.owner_type, file.owner_id], ['contract', 'reg-new-5'])
      assert.equal(await docCount(page), docs0, 'в «Документах» карточки ничего не появилось')
      const [args] = await rpcCalls(page, 'gpr_contract_save')
      assert.equal(args.p_contract.basis_s3_document_id, file.id)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Добавить этап подрядчика» из окна работы: к существующему договору — этап на этой работе; «Изменить» и «Удалить» у договоров; удаление договора — реестр не трогается', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.getByRole('button', { name: 'Изменить', exact: true }).count(), 4)
      assert.equal(await page.getByRole('button', { name: 'Удалить', exact: true }).count(), 4)
      await openRow(page, 'водопонижение', 'Водопонижение')
      await dialog(page).getByRole('button', { name: 'Добавить этап подрядчика' }).click()
      const dlg = contractWin(page)
      await dlg.getByLabel('К какому договору добавить этап').selectOption({ label: 'Договор № ДЕМО-01 от 20.11.2026 · ООО «Демо-Монолит»' })
      assert.equal(await dlg.locator('[data-stage-edit]').count(), 3, 'два этапа договора и новый на этой работе')
      assert.equal(await dlg.getByLabel('Наименование этапа 3').inputValue(), 'Водопонижение')
      assert.equal(await dlg.getByLabel('Начало этапа 3').inputValue(), '2027-01-18')
      assert.equal(await dlg.getByLabel('Окончание этапа 3').inputValue(), '2027-04-30')
      await dlg.getByLabel('Окончание этапа 3').fill('2027-05-07')
      // Порядок: новый этап — первым.
      await dlg.getByRole('button', { name: 'Поднять этап 3' }).click()
      await dlg.getByRole('button', { name: 'Поднять этап 2' }).click()
      assert.equal(await dlg.getByLabel('Наименование этапа 1').inputValue(), 'Водопонижение')
      await primary(page, 'Сохранить договор').click()
      await dlg.locator('[data-result="done"]').waitFor()
      const [args] = await rpcCalls(page, 'gpr_contract_save')
      assert.equal(args.p_id, 'gc-1')
      assert.deepEqual(args.p_stages.map((s) => [s.name, s.sort, s.id ? 'old' : 'new']), [['Водопонижение', 1, 'new'], ['Демонтаж ограждения (этап 1)', 2, 'old'], ['Разработка грунта котлована', 3, 'old']])
      await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click()
      assert.match(await dialog(page).innerText(), /ДЕМО-01 от 20\.11\.2026 · ООО «Демо-Монолит»\s+Водопонижение: 18\.01\.2027 — 07\.05\.2027\s+Окончание позже на 7 дней/, 'этап виден в окне работы после записи')
      await page.keyboard.press('Escape')
      await dialog(page).waitFor({ state: 'detached' })

      // Удаление договора: подтверждение; договор реестра остаётся.
      const regBefore = await page.evaluate(() => window.__fakeDb.contracts.length)
      await page.locator('[data-gpr-contract="gc-3"]').getByRole('button', { name: 'Удалить', exact: true }).click()
      const confirm = page.locator('.gpr-modal[role="dialog"]')
      assert.match(await confirm.innerText(), /Договор № ДЕМО-03 от 03\.12\.2026[\s\S]*вместе с этапами \(1\)[\s\S]*Договор в реестре не удаляется/)
      await confirm.getByRole('button', { name: 'Удалить договор' }).click()
      await page.locator('[data-gpr-contract="gc-3"]').waitFor({ state: 'detached' })
      assert.equal(await page.locator('.gpr-contract').count(), 3)
      assert.equal(await page.evaluate(() => window.__fakeDb.contracts.length), regBefore)
      assert.equal(await page.evaluate(() => window.__fakeDb.gpr_stages.filter((s) => s.gpr_contract_id === 'gc-3').length), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('договоры: без права «Объекты» кнопок нет; Escape закрывает верхнее окно, а не оба; телефон 390 — редактор на весь экран', async () => {
    const viewer = await open({ query: 'gpr=sample&noEdit=objects' })
    try {
      assert.equal(await viewer.page.getByRole('button', { name: /Добавить договор подряда|Добавить этап подрядчика/ }).count(), 0)
      assert.equal(await viewer.page.getByRole('button', { name: 'Изменить', exact: true }).count() + await viewer.page.getByRole('button', { name: 'Удалить', exact: true }).count(), 0)
      await openRow(viewer.page, '02.04', 'Демонтаж ограждения котлована')
      assert.equal(await dialog(viewer.page).getByRole('button', { name: /Добавить этап/ }).count(), 0)
    } finally {
      await viewer.close()
    }
    const { page, errors, close } = await open()
    try {
      await openRow(page, '02.04', 'Демонтаж ограждения котлована')
      await dialog(page).getByRole('button', { name: 'Добавить этап подрядчика' }).click()
      await contractWin(page).waitFor()
      assert.equal(await page.locator('.gpr-modal[role="dialog"]').count(), 2, 'окно работы под редактором')
      await page.keyboard.press('Escape')
      await contractWin(page).waitFor({ state: 'detached' })
      assert.equal(await page.locator('.gpr-modal[role="dialog"]').count(), 1, 'Escape закрыл только верхнее окно')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    const phone = await open({ viewport: { width: 390, height: 844 } })
    try {
      await phone.page.locator('[data-gpr-contract="gc-1"]').getByRole('button', { name: 'Изменить', exact: true }).click()
      const box = await contractWin(phone.page).boundingBox()
      assert.ok(box.width <= 390 && box.width >= 380 && box.height >= 800, `редактор на весь экран: ${box.width}×${box.height}`)
      const fits = await phone.page.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('.gpr-contract-dialog .gpr-modal-body').scrollWidth, document.querySelector('.gpr-contract-dialog .gpr-modal-body').clientWidth])
      assert.ok(fits[0] <= 390 && fits[1] <= fits[2] + 1, `содержимое шире экрана: ${fits}`)
      assert.deepEqual(phone.errors, [])
    } finally {
      await phone.close()
    }
  })

  it('файл-основание договора: с правом «Договоры» — имя файла ссылкой-предпросмотром; без права — «Файл договора» без ссылки и без имени, а номер, дата и подрядчик видны', async () => {
    const none = await open({ query: 'gpr=sample&noView=contracts&noEdit=contracts' })
    try {
      const card = none.page.locator('[data-gpr-contract="gc-4"]')
      assert.match(await card.innerText(), /Договор № ДЕМО-04 от 05\.12\.2026\s+ООО «Демо-Отделка»/)
      assert.match(await card.locator('.gpr-contract-basis').innerText(), /^Основание: Файл договора$/, 'в графике — нейтральная подпись')
      assert.doesNotMatch(await none.page.locator('.gpr-root').innerText(), /Договор ДЕМО-04\.pdf/, 'имени файла договора на странице нет')
      assert.equal(await none.page.evaluate(() => document.body.innerHTML.includes('Договор ДЕМО-04.pdf')), false, 'и в разметке')
      assert.equal(await card.locator('[data-basis="no-access"]').count(), 1)
      assert.equal(await card.locator('.gpr-contract-basis').getByRole('button').count(), 0, 'у файла договора нет ни ссылки, ни кнопки')
      assert.equal(await none.page.locator('[data-gpr-contract="gc-1"]').getByRole('button', { name: /Договор генерального подряда/ }).count(), 1, 'документ карточки объекта — по-прежнему ссылкой')
      assert.deepEqual(none.errors, [])
    } finally {
      await none.close()
    }
    for (const query of ['gpr=sample', 'gpr=sample&noEdit=contracts', 'gpr=sample&noView=contracts']) {
      const some = await open({ query })
      try {
        // С правом на файлы договоров — имя файла (читается из s3_documents), ссылкой-предпросмотром.
        await some.page.locator('[data-gpr-contract="gc-4"]').getByRole('button', { name: 'Договор ДЕМО-04.pdf' }).click()
        await some.page.locator('.s3-doc-modal-frame').waitFor()
        assert.equal(await some.page.locator('.s3-doc-modal-title').innerText(), 'Договор ДЕМО-04.pdf', query)
        assert.deepEqual(some.errors, [])
      } finally {
        await some.close()
      }
    }
  })

  it('5000 строк (gpr=big): в разметке только видимая часть; «Раскрыть все», поиск и прокрутка до конца укладываются во время', async () => {
    const warm = await open() // модули стенда компилируются при первом открытии — в замер не входят
    await warm.close()
    const t0 = Date.now()
    const { page, errors, close } = await open({ query: 'gpr=big' })
    try {
      const ready = Date.now() - t0
      assert.ok(ready < 8000, `до «ready» ${ready} мс`)
      assert.equal(await workTotal(page), 50, 'больше 600 строк — по умолчанию раскрыты только 50 разделов')
      assert.ok(await rendered(page) <= 60)
      const t1 = Date.now()
      await page.getByRole('button', { name: 'Раскрыть все' }).click()
      await page.waitForFunction(() => document.querySelector('.gpr-scroll').dataset.workTotal === '5000')
      const expandMs = Date.now() - t1
      assert.ok(expandMs < 6000, `«Раскрыть все»: ${expandMs} мс`)
      assert.ok(await rendered(page) < 100, `в разметке ${await rendered(page)} строк из 5000`)
      const nodes = await page.evaluate(() => document.querySelectorAll('.gpr-root *').length)
      assert.ok(nodes < 6000, `элементов в разметке: ${nodes}`)
      assert.ok(await page.locator('.gpr-row--work').count() < 100)
      await page.locator('.gpr-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })
      await page.locator('[data-row="big-5000"]').waitFor({ timeout: 5000 })
      assert.equal(await page.locator('[data-row="big-1"]').count(), 0, 'верх списка из разметки ушёл')
      const t2 = Date.now()
      await search(page, 'котлована')
      const searchMs = Date.now() - t2
      assert.ok(searchMs < 6000, `поиск: ${searchMs} мс`)
      assert.match(await page.locator('.gpr-found').innerText(), /Найдено работ: 500/)
      assert.equal(await workTotal(page), 550, '500 найденных и 50 разделов-предков')
      assert.ok(await rendered(page) < 100)
      await page.waitForFunction(() => document.querySelector('.gpr-scroll').scrollTop === 0) // новый поиск возвращает список наверх
      await page.locator('.gpr-work-name', { hasText: 'элемента 1-3' }).first().click()
      assert.match(await dialog(page).locator('h3').innerText(), /^S01\.03 Разработка котлована под элемента 1-3$/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('гонки загрузки (latency=400): двойное «Обновить» читает один раз; новая действующая редакция — строки один раз; закрытое окно предпросмотр не открывает', async () => {
    const count = (page, table) => page.evaluate((t) => window.__supabaseStats.requests.filter((r) => r.table === t && r.op === 'select').length, table)
    const refreshBtn = (page) => page.locator('.gpr-head-actions button').first()
    const idle = (page) => page.waitForFunction(() => document.querySelector('.gpr-head-actions button')?.textContent === 'Обновить')

    const dbl = await open({ query: 'gpr=sample&latency=400' })
    try {
      const [rows0, revs0] = await Promise.all([count(dbl.page, 'gpr_rows'), count(dbl.page, 'gpr_revisions')])
      await dbl.page.evaluate(() => { const b = document.querySelector('.gpr-head-actions button'); b.click(); b.click() })
      await dbl.page.waitForFunction(() => document.querySelector('.gpr-head-actions button').disabled)
      assert.equal(await refreshBtn(dbl.page).innerText(), 'Обновляем…', 'на время загрузки кнопка выключена')
      await idle(dbl.page)
      assert.equal(await count(dbl.page, 'gpr_rows') - rows0, 1, 'строки читались один раз')
      assert.equal(await count(dbl.page, 'gpr_revisions') - revs0, 2, 'редакции и строки MD — по одному запросу')
      assert.deepEqual(dbl.errors, [])
    } finally {
      await dbl.close()
    }

    const swap = await open({ query: 'gpr=sample&latency=400' })
    try {
      await swap.page.evaluate(() => window.__gprColleague())
      const rows0 = await count(swap.page, 'gpr_rows')
      await refreshBtn(swap.page).click()
      await swap.page.locator('.gpr-root[data-revision="2"]').waitFor()
      await idle(swap.page)
      await swap.page.waitForTimeout(1200)
      assert.equal(await count(swap.page, 'gpr_rows') - rows0, 1, 'действующая редакция сменилась — строки новой читаются один раз, а не дважды')
      assert.match(await swap.page.locator('.gpr-head-meta').innerText(), /Редакция № 2 · Основание: ДС № 1 от 01\.03\.2027 · Сидорова Мария/)
      assert.deepEqual(swap.errors, [])
    } finally {
      await swap.close()
    }

    const closed = await open({ query: 'gpr=history&latency=400' })
    try {
      await openRow(closed.page, '02.04', 'Демонтаж ограждения котлована')
      await dialog(closed.page).getByRole('button', { name: 'Открыть ДС' }).click()
      await closed.page.keyboard.press('Escape')
      await dialog(closed.page).waitFor({ state: 'detached' })
      await closed.page.waitForTimeout(2000)
      assert.equal(await closed.page.locator('.s3-doc-modal-overlay').count(), 0, 'окно закрыли до ответа — предпросмотр не открылся')
      assert.deepEqual(closed.errors, [])
    } finally {
      await closed.close()
    }
  })

  it('«Выгрузить» при просмотре прежней редакции отдаёт действующую (паспорт прежней загрузка отклонила бы как устаревший)', async () => {
    const { page, errors, close } = await open({ query: 'gpr=history' })
    try {
      assert.equal(await page.getByRole('button', { name: 'Выгрузить в Excel' }).count(), 1, 'у действующей — обычная подпись')
      await page.getByRole('button', { name: /История редакций/ }).click()
      await page.locator('.gpr-history-item[data-status="archived"]').getByRole('button', { name: 'Открыть для просмотра' }).click()
      await page.locator('[data-gpr-banner="archived"]').waitFor()
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Выгрузить действующую в Excel' }).click()])
      assert.match(download.suggestedFilename(), /редакция 2 —/)
      const parsed = parseGprExcel(new Uint8Array(fs.readFileSync(await download.path())), { objectId: OBJECT })
      assert.equal(parsed.ok, true)
      assert.equal(parsed.passport.revision_id, 'gr-2')
      assert.equal(parsed.passport.revision_no, '2')
      assert.equal(parsed.rows.find((r) => r.code === '02.04').end, '2027-04-15', 'сроки действующей редакции')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('стили: окна выше полосы меню на 641–768 px и на телефоне, ниже предпросмотра файла; подписи на подсвеченных строках — --text-secondary', async () => {
    const zOf = async (viewport) => {
      const { page, errors, close } = await open({ viewport })
      try {
        await page.getByRole('button', { name: /История редакций/ }).click()
        const z = await page.locator('.gpr-modal-overlay').evaluate((el) => getComputedStyle(el).zIndex)
        assert.deepEqual(errors, [])
        return z
      } finally {
        await close()
      }
    }
    assert.equal(await zOf({ width: 700, height: 900 }), '1255', 'планшет: .mobile-topbar (1250) действует до 768 px')
    assert.equal(await zOf({ width: 390, height: 900 }), '1255')
    assert.equal(await zOf({ width: 1400, height: 1000 }), '1000')

    const { page, errors, close } = await open()
    try {
      await search(page, 'дренаж')
      const [got, want] = await page.evaluate(() => {
        const probe = document.createElement('i')
        probe.style.color = 'var(--text-secondary)'
        document.body.append(probe)
        const expected = getComputedStyle(probe).color
        probe.remove()
        return [getComputedStyle(document.querySelector('.gpr-row--conflict .gpr-work-meta')).color, expected]
      })
      assert.equal(got, want, 'на подсвеченной строке «Требует уточнения» — --text-secondary, не --text-tertiary')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
