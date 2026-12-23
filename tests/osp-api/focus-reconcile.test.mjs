// Сверка строк выгрузки «Контур.Фокус» с реестром (server/osp-api/src/lib/focus/reconcile.js): чистые функции, без БД.
// Обещанное (план этапа 2, §4 пп. 3–4): ИНН 10/12 с контрольной цифрой; дубли ИНН по всему файлу до исключения строк с прочими
// ошибками; точный ИНН — одна строка и одна карточка; исторические формы — только признак неоднозначности; КПП и ОГРН при заполнении
// с обеих сторон совпадают; пустой ОГРН карточки заполняется; полное наименование обновляется при непустом значении; актуальность —
// более ранняя дата пропуск, та же дата unchanged или same_date_conflict, более свежая — замена блока целиком. Все данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  FOCUS_SKIP_CODES, isHistoricalInnForm, mergeCompanyDetails, mergeRegistryPart, normalizeInn, normalizeKpp, prepareRows, reconcileRows,
} from '../../server/osp-api/src/lib/focus/reconcile.js'
import { jsonbTextBytes } from '../../server/osp-api/src/lib/focus/companyCells.js'
import { FOCUS_BLOCK_GROUPS, FOCUS_BLOCK_PATHS, comparableFocusData, mergeFocusData } from '../../server/osp-api/src/lib/focus/focusData.js'
import { DETAILS_LIMITS } from '../../server/osp-api/src/lib/focus/limits.js'
import { fakeInn10, fakeInn12, fakeOgrn13, fakeOgrnip15 } from './lib/focus-xlsx-builder.mjs'
import { fileRow as baseRow } from './lib/focus-rows.mjs'

const INN = fakeInn10('990100011')
const INN2 = fakeInn10('990100022')
const INN_ZERO = fakeInn10('020100033') // начинается с нуля
const INN_IP = fakeInn12('9901000044')
const OGRN = fakeOgrn13('199010000001')
const OGRN2 = fakeOgrn13('199010000002')
const OGRNIP = fakeOgrnip15('31990100000003')
const JOB = '11111111-1111-4111-8111-111111111111'
const JOB2 = '22222222-2222-4222-8222-222222222222'

// Строка выгрузки с ИНН по умолчанию INN (tests/osp-api/lib/focus-rows.mjs).
const fileRow = (over = {}) => baseRow({ inn: INN, innRaw: INN, ...over })
const card = (over = {}) => ({ id: 'c0000000-0000-4000-8000-000000000001', inn: INN, kpp: null, ogrn: null, fullName: null, focusReportDate: null, focusData: null, ...over })
const run = (rows, cards, over = {}) => reconcileRows({ rows, reportDate: '2026-12-10', cards, jobId: JOB, fileName: 'Мои_контрагенты.xlsx', sheet: 'Список организаций', ...over })
const codes = (res) => res.skips.map((s) => `${s.row}:${s.code}`)
const sourceKindOf = (c) => c.focusData.source.kind

describe('сверка выгрузки Контур.Фокус с реестром', () => {
  it('точный ИНН, одна строка и одна карточка: запись; блок отчёта с source.jobId, остальные поля карточки не затрагиваются', () => {
    const res = run([fileRow({ ogrn: OGRN, fullName: 'Общество «Тест»', row: 7 })], [card()])
    assert.equal(res.skips.length, 0)
    assert.equal(res.updates.length, 1)
    const [u] = res.updates
    assert.equal(u.cardId, 'c0000000-0000-4000-8000-000000000001')
    assert.equal(u.ogrn, OGRN)
    assert.equal(u.fullName, 'Общество «Тест»')
    assert.deepEqual(Object.keys(u.focusData), ['company', 'checks', 'finance', 'arbitration', 'enforcement', 'source'])
    assert.deepEqual(u.focusData.source, { fileName: 'Мои_контрагенты.xlsx', sheet: 'Список организаций', row: 7, kind: 'registry', absent: [], jobId: JOB })
    assert.deepEqual(Object.keys(u), ['row', 'cardId', 'ogrn', 'fullName', 'focusData', 'focusDetails'], 'ни inn, ни kpp, ни статуса в решении нет')
    assert.equal(u.focusDetails, null, 'реестровая выгрузка расширенных сведений не пишет')
    assert.deepEqual(res.counts, { rows: 1, updated: 1, unchanged: 0, skippedRows: 0, byCode: {} })
  })

  it('ИНН ИП (12 знаков) и ОГРНИП — те же правила; ИНН с ведущим нулём точен', () => {
    const res = run([fileRow({ inn: INN_IP, ogrn: OGRNIP, row: 2 }), fileRow({ inn: INN_ZERO, row: 3 })],
      [card({ id: 'c1', inn: INN_IP }), card({ id: 'c2', inn: INN_ZERO })])
    assert.deepEqual(res.updates.map((u) => u.cardId), ['c1', 'c2'])
    assert.equal(res.updates[0].ogrn, OGRNIP)
  })

  it('ИНН с неверной контрольной цифрой пропускается даже без ошибки разбора (повторная проверка)', () => {
    const bad = `${INN.slice(0, 9)}${(Number(INN[9]) + 1) % 10}`
    const res = run([fileRow({ inn: bad })], [card({ inn: bad })])
    assert.deepEqual(codes(res), ['2:inn_invalid'])
    assert.equal(res.updates.length, 0)
    assert.deepEqual(codes(run([fileRow({ inn: null })], [])), ['2:inn_missing'])
  })

  describe('дубли ИНН', () => {
    it('в файле: обе строки пары пропущены, остальные нет', () => {
      const res = run([fileRow({ row: 2 }), fileRow({ row: 3, inn: INN2 }), fileRow({ row: 4 })], [card(), card({ id: 'c2', inn: INN2 })])
      assert.deepEqual(codes(res), ['2:inn_duplicate', '4:inn_duplicate'])
      assert.deepEqual(res.updates.map((u) => u.cardId), ['c2'])
      assert.equal(res.counts.skippedRows, 2)
    })
    it('дубли считаются до исключения строк с прочими ошибками: строка с ошибкой тоже занимает ИНН', () => {
      const broken = fileRow({ row: 3, errors: [{ code: 'balance_invalid', field: 'balance', column: 'Z' }] })
      const res = run([fileRow({ row: 2 }), broken], [card()])
      assert.deepEqual(codes(res), ['2:inn_duplicate', '3:balance_invalid', '3:inn_duplicate'])
      assert.equal(res.updates.length, 0, 'вторая строка не должна «выиграть» только потому, что соседняя исключена по ошибке')
      assert.equal(res.counts.skippedRows, 2)
    })
    it('строка с потерянным нулём (inn_digits_lost) дублирует годную строку того же ИНН: обе пропущены, карточка не пишется', () => {
      const lost = { code: 'inn_digits_lost', field: 'inn', column: 'B' }
      const dropped = INN_ZERO.replace(/^0+/, '')
      const a = fileRow({ row: 2, inn: INN_ZERO, innRaw: INN_ZERO })
      const b = fileRow({ row: 3, inn: null, innRaw: dropped, errors: [lost] })
      const res = run([a, b], [card({ inn: INN_ZERO })])
      assert.deepEqual(codes(res), ['2:inn_duplicate', '3:inn_digits_lost', '3:inn_duplicate'])
      assert.equal(res.updates.length, 0)
      assert.equal(res.counts.skippedRows, 2)
      // Порядок строк не важен, пробелы в innRaw тоже.
      assert.deepEqual(codes(run([b, a], [card({ inn: INN_ZERO })])), ['2:inn_duplicate', '3:inn_digits_lost', '3:inn_duplicate'])
      assert.deepEqual(codes(run([a, { ...b, innRaw: ` ${dropped} ` }], [card({ inn: INN_ZERO })])), ['2:inn_duplicate', '3:inn_digits_lost', '3:inn_duplicate'])
      // Потерянный ноль другого ИНН ничему не мешает; innRaw не из цифр — тоже.
      const other = fileRow({ row: 3, inn: null, innRaw: INN2.replace(/^0+/, '').slice(1), errors: [lost] })
      assert.deepEqual(codes(run([a, other], [card({ inn: INN_ZERO })])), ['3:inn_digits_lost'])
      assert.deepEqual(codes(run([a, { ...b, innRaw: 'abc' }], [card({ inn: INN_ZERO })])), ['3:inn_digits_lost'])
      assert.deepEqual(codes(run([a, { ...b, errors: [{ code: 'inn_invalid', field: 'inn', column: 'B' }] }], [card({ inn: INN_ZERO })])), ['3:inn_invalid'], 'другие ошибки ИНН — не повод считать дублем')
      const prep = prepareRows([a, b])
      assert.deepEqual([...prep.duplicates], [INN_ZERO])
      assert.deepEqual([...prep.lostDuplicateRows], [3])
      assert.deepEqual(prep.matchableInns, [])
    })
    it('в реестре: две карточки с точным ИНН — card_ambiguous', () => {
      const res = run([fileRow()], [card({ id: 'a' }), card({ id: 'b' })])
      assert.deepEqual(codes(res), ['2:card_ambiguous'])
      assert.equal(res.updates.length, 0)
    })
  })

  describe('исторические формы ИНН в реестре — признак неоднозначности, не основание для записи', () => {
    it('isHistoricalInnForm зеркалит SAME_INN: цифры целиком или число отдельным словом с точностью до ведущих нулей', () => {
      const yes = [`${INN}/770101001`, `${INN} / 770101001`, `770101001/${INN}`, `${INN}, ${INN2}`, `${INN2};${INN}`, `${INN.slice(0, 5)} ${INN.slice(5)}`,
        `00${INN}`, `ИНН ${INN}`]
      for (const text of yes) assert.equal(isHistoricalInnForm(text, INN), true, text)
      assert.equal(isHistoricalInnForm(INN_ZERO.slice(1), INN_ZERO), true, 'потерян ведущий ноль')
      const no = [INN2, `${INN}1`, `1${INN}`, `${INN.slice(0, 9)}`, '', null, `${INN}${INN2}`]
      for (const text of no) assert.equal(isHistoricalInnForm(text, INN), false, String(text))
      assert.equal(isHistoricalInnForm('0', '0000000000'), false, 'ИНН из одних нулей ничему не равен')
    })
    it('только историческая запись (потерян ноль, КПП через «/», несколько ИНН): card_historical_form, запись невозможна', () => {
      for (const inn of [INN_ZERO.slice(1), `${INN_ZERO}/770101001`, `${INN2}, ${INN_ZERO}`, `ИНН ${INN_ZERO}`]) {
        const res = run([fileRow({ inn: INN_ZERO })], [card({ inn })])
        assert.deepEqual(codes(res), ['2:card_historical_form'], inn)
        assert.equal(res.updates.length, 0)
      }
    })
    it('пара чистого и исторического ИНН: card_ambiguous, чистая карточка не пишется', () => {
      const res = run([fileRow()], [card({ id: 'clean' }), card({ id: 'hist', inn: `${INN}/770101001` })])
      assert.deepEqual(codes(res), ['2:card_ambiguous'])
      assert.equal(res.updates.length, 0)
    })
    it('пробелы и неразрывные пробелы внутри ИНН карточки — точное совпадение, а не историческая форма', () => {
      const res = run([fileRow()], [card({ inn: ` ${INN.slice(0, 4)}\u00a0${INN.slice(4, 7)} ${INN.slice(7)}\u202f` })])
      assert.deepEqual(res.updates.map((u) => u.cardId), ['c0000000-0000-4000-8000-000000000001'])
    })
    it('карточка без ИНН и чужой ИНН не мешают; нет карточки — card_not_found', () => {
      const res = run([fileRow()], [card({ inn: null }), card({ id: 'x', inn: INN2 })])
      assert.deepEqual(codes(res), ['2:card_not_found'])
    })
  })

  describe('КПП и ОГРН/ОГРНИП', () => {
    it('заполнены с обеих сторон и различаются — kpp_mismatch / ogrn_mismatch (обе причины, если обе), запись не идёт', () => {
      const res = run([fileRow({ kpp: '770101001', ogrn: OGRN })], [card({ kpp: '770101002', ogrn: OGRN2 })])
      assert.deepEqual(res.skips, [{ row: 2, code: 'kpp_mismatch', field: 'kpp' }, { row: 2, code: 'ogrn_mismatch', field: 'ogrn' }])
      assert.equal(res.updates.length, 0)
    })
    it('пустой КПП с любой стороны — не конфликт; совпадение с учётом регистра и пробелов — не конфликт', () => {
      assert.equal(run([fileRow({ kpp: null })], [card({ kpp: '770101001' })]).updates.length, 1)
      assert.equal(run([fileRow({ kpp: '770101001' })], [card({ kpp: null })]).updates.length, 1)
      assert.equal(run([fileRow({ kpp: '7701A1001' })], [card({ kpp: ' 7701a 1001' })]).updates.length, 1)
      assert.equal(run([fileRow({ kpp: '770101001' })], [card({ kpp: '' })]).updates.length, 1)
    })
    it('пустой ОГРН карточки заполняется значением файла; заполненный остаётся, если файл не называет ОГРН; равный — без конфликта', () => {
      assert.equal(run([fileRow({ ogrn: OGRN })], [card({ ogrn: null })]).updates[0].ogrn, OGRN)
      assert.equal(run([fileRow({ ogrn: OGRN })], [card({ ogrn: '' })]).updates[0].ogrn, OGRN)
      assert.equal(run([fileRow({ ogrn: null })], [card({ ogrn: OGRN })]).updates[0].ogrn, OGRN)
      assert.equal(run([fileRow({ ogrn: OGRN })], [card({ ogrn: OGRN })]).updates[0].ogrn, OGRN)
      assert.equal(run([fileRow({ ogrn: null })], [card({ ogrn: null })]).updates[0].ogrn, null)
    })
    it('полное наименование (столбец E): непустое заменяет, пустое — оставляет прежнее', () => {
      assert.equal(run([fileRow({ fullName: 'Новое полное' })], [card({ fullName: 'Старое полное' })]).updates[0].fullName, 'Новое полное')
      assert.equal(run([fileRow({ fullName: null })], [card({ fullName: 'Старое полное' })]).updates[0].fullName, 'Старое полное')
      assert.equal(run([fileRow({ fullName: '   ' })], [card({ fullName: 'Старое полное' })]).updates[0].fullName, 'Старое полное')
      assert.equal(run([fileRow({ fullName: null })], [card({ fullName: null })]).updates[0].fullName, null)
    })
  })

  describe('строки с ошибками разбора', () => {
    it('каждая причина — отдельная запись с полем файла; карточка не ищется и не пишется', () => {
      const errors = [{ code: 'balance_invalid', field: 'balance', column: 'Z' }, { code: 'formula_cell', field: 'checks', column: 'BD' }]
      const res = run([fileRow({ errors })], [card()])
      assert.deepEqual(res.skips, [{ row: 2, code: 'balance_invalid', field: 'balance' }, { row: 2, code: 'formula_cell', field: 'checks' }])
      assert.equal(res.counts.skippedRows, 1, 'строка одна, причин две')
      assert.deepEqual(res.counts.byCode, { balance_invalid: 1, formula_cell: 1 })
    })
    it('prepareRows: ИНН для запроса карточек — только годные и не дубли, без дублей в списке', () => {
      const rows = [fileRow({ row: 2 }), fileRow({ row: 3, inn: INN2 }), fileRow({ row: 4, inn: INN2 }), fileRow({ row: 5, inn: INN_ZERO, errors: [{ code: 'x_invalid', field: 'x', column: 'A' }] }), fileRow({ row: 6, inn: null })]
      const prep = prepareRows(rows)
      assert.deepEqual(prep.matchableInns, [INN])
      assert.deepEqual([...prep.duplicates], [INN2])
    })
  })

  describe('актуальность отчёта', () => {
    const old = (date, over = {}) => {
      const data = run([fileRow(over)], [card()], { reportDate: date }).updates[0].focusData
      return card({ focusReportDate: date, focusData: data, ogrn: over.ogrn ?? null, fullName: over.fullName ?? null })
    }
    it('первый отчёт и отчёт позже имеющегося — запись; карточка с ОГРН и без отчёта (после смены КПП) — как первый', () => {
      assert.equal(run([fileRow()], [card()]).updates.length, 1)
      assert.equal(run([fileRow()], [old('2026-12-01')]).updates.length, 1)
      assert.equal(run([fileRow()], [card({ ogrn: OGRN, fullName: 'Полное', focusData: null, focusReportDate: null })]).updates.length, 1)
    })
    it('порядок решает дата отчёта: блок отчёта у карточки другой даты не читается (null), и это не «первого отчёта нет»', () => {
      assert.deepEqual(codes(run([fileRow()], [card({ focusReportDate: '2026-12-11', focusData: null })])), ['2:report_older'])
      assert.equal(run([fileRow()], [card({ focusReportDate: '2026-12-01', focusData: null })]).updates.length, 1)
      assert.deepEqual(codes(run([fileRow()], [card({ focusReportDate: '2026-12-10', focusData: null })])), ['2:same_date_conflict'], 'при той же дате блок обязан быть; нет — не пишем')
    })
    it('более ранняя дата — report_older, карточка не пишется', () => {
      const res = run([fileRow()], [old('2026-12-11')])
      assert.deepEqual(codes(res), ['2:report_older'])
      assert.deepEqual(res.skips[0], { row: 2, code: 'report_older', field: null })
      assert.equal(res.updates.length + res.unchanged, 0)
    })
    it('та же дата и то же содержание — unchanged (запись не нужна), в том числе при другом имени файла, строке и задании', () => {
      const res = run([fileRow({ row: 9 })], [old('2026-12-10')], { fileName: 'другое.xlsx', jobId: JOB2 })
      assert.equal(res.unchanged, 1)
      assert.equal(res.updates.length, 0)
      assert.equal(res.skips.length, 0)
      assert.deepEqual(res.counts, { rows: 1, updated: 0, unchanged: 1, skippedRows: 0, byCode: {} })
    })
    it('та же дата, различается только запись денег («1250.40» и «1250.4») — unchanged', () => {
      const a = old('2026-12-10', { values: { finance: { revenue: '1250.40' } } })
      const res = run([fileRow({ values: { finance: { revenue: '1250.4' } } })], [a])
      assert.equal(res.unchanged, 1)
    })
    it('та же дата, другое содержание — same_date_conflict; текст и порядок отметок значимы; 0 и null различаются', () => {
      const base = old('2026-12-10')
      assert.deepEqual(codes(run([fileRow({ values: { finance: { revenue: '9' } } })], [base])), ['2:same_date_conflict'])
      assert.deepEqual(codes(run([fileRow({ values: { checks: [{ text: 'Другая отметка', tone: 'neutral' }] } })], [base])), ['2:same_date_conflict'], 'другой текст отметки')
      assert.deepEqual(codes(run([fileRow({ values: { checks: [{ text: 'Б', tone: 'neutral' }, { text: 'А', tone: 'neutral' }] } })], [old('2026-12-10', { values: { checks: [{ text: 'А', tone: 'neutral' }, { text: 'Б', tone: 'neutral' }] } })])), ['2:same_date_conflict'])
      assert.deepEqual(codes(run([fileRow({ values: { enforcement: { count: 0, amount: null } } })], [old('2026-12-10', { values: { enforcement: { count: null, amount: null } } })])), ['2:same_date_conflict'])
    })
    it('та же дата, различается только тон отметок (правила тона расширили) — unchanged, а не same_date_conflict; запись не нужна', () => {
      const stored = old('2026-12-10', { values: { checks: [{ text: 'Активность в течение года', tone: 'neutral' }, { text: 'Б', tone: 'neutral' }] } })
      const res = run([fileRow({ values: { checks: [{ text: 'Активность в течение года', tone: 'warning' }, { text: 'Б', tone: 'warning' }] } })], [stored])
      assert.equal(res.unchanged, 1)
      assert.equal(res.updates.length, 0)
      assert.equal(res.skips.length, 0)
      assert.deepEqual(res.counts, { rows: 1, updated: 0, unchanged: 1, skippedRows: 0, byCode: {} })
      // Порядок и текст по-прежнему значимы даже при том же тоне.
      assert.deepEqual(codes(run([fileRow({ values: { checks: [{ text: 'Б', tone: 'warning' }, { text: 'Активность в течение года', tone: 'warning' }] } })], [stored])), ['2:same_date_conflict'])
    })
    it('та же дата: сравнение включает ОГРН и полное наименование результата — «заполнил бы ОГРН» уже конфликт, «осталось бы как есть» — нет', () => {
      const base = old('2026-12-10')
      assert.deepEqual(codes(run([fileRow({ ogrn: OGRN })], [base])), ['2:same_date_conflict'])
      assert.deepEqual(codes(run([fileRow({ fullName: 'Новое имя' })], [base])), ['2:same_date_conflict'])
      const withReq = old('2026-12-10', { ogrn: OGRN, fullName: 'Имя' })
      assert.equal(run([fileRow({ ogrn: null, fullName: null })], [withReq]).unchanged, 1, 'файл без ОГРН и имени ничего бы не изменил')
      assert.equal(run([fileRow({ ogrn: OGRN, fullName: 'Имя' })], [withReq]).unchanged, 1)
    })
    it('более свежий отчёт заменяет блок целиком, включая пустые поля', () => {
      const previous = old('2026-12-01', { values: { company: { smeCategory: 'Малое предприятие', otherInfo: 'Было' }, finance: { revenue: '5' } } })
      assert.equal(previous.focusData.company.smeCategory, 'Малое предприятие')
      const res = run([fileRow({ values: { company: { smeCategory: null, otherInfo: null }, finance: { revenue: null, netProfit: null, balance: null, year: null } } })], [previous])
      const data = res.updates[0].focusData
      assert.equal(data.company.smeCategory, null)
      assert.equal(data.company.otherInfo, null)
      assert.deepEqual(data.finance, { year: null, revenue: null, netProfit: null, balance: null })
    })
    it('решение не меняет входные данные', () => {
      const rows = [fileRow({ ogrn: OGRN })]
      const cards = [card()]
      const before = JSON.stringify([rows, cards])
      run(rows, cards)
      assert.equal(JSON.stringify([rows, cards]), before)
    })
  })

  describe('виды выгрузки: source.kind, focus_details и правило одной даты', () => {
    const DATE = '2026-12-10'
    const details = { version: 1, heads: [{ position: 'Генеральный директор', name: 'Иванов Иван Иванович', inn: fakeInn12('9901000055'), since: null }], warnings: [] }
    const companyRun = (rows, cards, over = {}) => run(rows, cards, { kind: 'company', sheet: 'Сводка и история', ...over })
    // Сохранённая карточка: отчёт этого вида на дату; legacy — отчёт прежнего выпуска, без source.kind.
    const stored = (kind, date, over = {}) => {
      const upd = run([fileRow(over)], [card()], { reportDate: date, kind }).updates[0]
      return card({ focusReportDate: date, focusData: upd.focusData, ogrn: over.ogrn ?? null, fullName: over.fullName ?? null })
    }
    const legacy = (date, over = {}) => {
      const c = stored('registry', date, over)
      delete c.focusData.source.kind
      return c
    }
    const company = (over = {}) => fileRow({ details, ...over })
    const diff = { values: { finance: { revenue: '9' } } }

    it('source.kind: у реестровой — registry (по умолчанию), у детальной — company; focus_details — часть своей выгрузки с датой отчёта', () => {
      const reg = run([company()], [card()]).updates[0]
      assert.equal(reg.focusData.source.kind, 'registry')
      assert.deepEqual(reg.focusDetails, { ...details, reportDate: DATE }, 'details строки реестра — часть ключа registry')
      assert.equal(run([fileRow()], [card()]).updates[0].focusDetails, null, 'строка реестра без details — колонку не трогаем')
      const comp = companyRun([company()], [card()]).updates[0]
      assert.equal(comp.focusData.source.kind, 'company')
      assert.deepEqual(comp.focusDetails, { ...details, reportDate: DATE })
      assert.notEqual(comp.focusDetails, details, 'сведения строки не делятся с записью')
      assert.equal(details.reportDate, undefined)
      assert.equal(companyRun([fileRow()], [card()]).updates[0].focusDetails, null, 'строка без details — колонку не трогаем')
    })

    it('детальная поверх реестровой той же даты — updated (даже при том же содержании): замена блока и запись focus_details', () => {
      for (const over of [{}, diff]) {
        const res = companyRun([company(over)], [stored('registry', DATE)])
        assert.equal(res.updates.length, 1, JSON.stringify(over))
        assert.equal(res.unchanged, 0)
        assert.deepEqual(res.skips, [])
        assert.equal(res.updates[0].focusData.source.kind, 'company')
        assert.deepEqual(res.updates[0].focusDetails, { ...details, reportDate: DATE })
      }
    })

    it('реестровая поверх детальной той же даты — unchanged (детальная полнее), даже при другом содержании; карточка не пишется', () => {
      for (const over of [{}, diff]) {
        const res = run([fileRow(over)], [stored('company', DATE)])
        assert.equal(res.unchanged, 1, JSON.stringify(over))
        assert.equal(res.updates.length, 0)
        assert.deepEqual(res.skips, [])
        assert.deepEqual(res.counts, { rows: 1, updated: 0, unchanged: 1, skippedRows: 0, byCode: {} })
      }
    })

    it('детальная поверх детальной той же даты — как раньше: то же содержание unchanged, иное same_date_conflict', () => {
      assert.equal(companyRun([company()], [stored('company', DATE)]).unchanged, 1)
      const res = companyRun([company(diff)], [stored('company', DATE)])
      assert.deepEqual(codes(res), ['2:same_date_conflict'])
      assert.equal(res.updates.length, 0)
    })

    it('реестровая поверх реестровой той же даты — как раньше', () => {
      assert.equal(run([fileRow()], [stored('registry', DATE)]).unchanged, 1)
      assert.deepEqual(codes(run([fileRow(diff)], [stored('registry', DATE)])), ['2:same_date_conflict'])
    })

    it('отчёт прежнего выпуска без source.kind — реестровый: детальная заменяет, реестровая — по содержанию', () => {
      assert.equal(sourceKindOf(legacy(DATE)), undefined)
      const over = companyRun([company()], [legacy(DATE)])
      assert.equal(over.updates.length, 1)
      assert.equal(over.updates[0].focusData.source.kind, 'company')
      assert.equal(run([fileRow()], [legacy(DATE)]).unchanged, 1)
      assert.deepEqual(codes(run([fileRow(diff)], [legacy(DATE)])), ['2:same_date_conflict'])
    })

    it('другая дата: новее — запись любого вида, старше — report_older; реестровая без расширенных сведений focus_details не трогает', () => {
      for (const kind of ['registry', 'company']) {
        const older = stored(kind, '2026-12-01')
        assert.equal(companyRun([company()], [older]).updates.length, 1, `детальная новее ${kind}`)
        assert.equal(run([fileRow()], [older]).updates.length, 1, `реестровая новее ${kind}`)
        const newer = stored(kind, '2026-12-11')
        assert.deepEqual(codes(companyRun([company()], [newer])), ['2:report_older'], `детальная старше ${kind}`)
        assert.deepEqual(codes(run([fileRow()], [newer])), ['2:report_older'], `реестровая старше ${kind}`)
      }
      const upd = run([fileRow()], [stored('company', '2026-12-01')]).updates[0]
      assert.equal(upd.focusData.source.kind, 'registry')
      assert.equal(upd.focusDetails, null)
    })

    describe('расширенные сведения пишутся по своей дате, независимо от решения о стандартном блоке', () => {
      const dated = (c, d, date = DATE) => ({ ...c, focusDetails: d === null ? null : { ...d, reportDate: date } })
      const written = (res) => res.detailsOnly.map((u) => [u.row, u.cardId, u.focusDetails.reportDate])
      const NEWER = '2026-12-11'
      const OLDER = '2026-12-09'
      const CARD_ID = 'c0000000-0000-4000-8000-000000000001'
      const other = { ...details, heads: [{ position: 'Директор', name: 'Петров Пётр Петрович', inn: null, since: null }] }

      it('отчёт карточки новее файла, сведений нет: стандартный блок — report_older, сведения записываются отдельно со своей датой (дата отчёта карточки не меняется)', () => {
        const res = companyRun([company()], [stored('registry', NEWER)])
        assert.deepEqual(codes(res), ['2:report_older'])
        assert.equal(res.updates.length, 0)
        assert.deepEqual(res.detailsOnly, [{ row: 2, cardId: CARD_ID, focusDetails: { ...details, reportDate: DATE } }])
        assert.notEqual(res.detailsOnly[0].focusDetails, details, 'сведения строки не делятся с записью')
        assert.deepEqual(res.counts, { rows: 1, updated: 0, unchanged: 0, skippedRows: 1, byCode: { report_older: 1 }, detailsUpdated: 1 })
        assert.equal(res.counts.rows, res.counts.updated + res.counts.unchanged + res.counts.skippedRows, 'rows = updated + unchanged + skipped сохраняется')
      })

      it('сохранённые сведения старше файла — обновить; той же даты и иные — обновить; новее файла — не трогать', () => {
        const base = stored('registry', NEWER)
        assert.deepEqual(written(companyRun([company()], [dated(base, other, OLDER)])), [[2, CARD_ID, DATE]], 'сведения D-1')
        assert.deepEqual(written(companyRun([company()], [dated(base, other, DATE)])), [[2, CARD_ID, DATE]], 'та же дата, иные сведения')
        const newer = companyRun([company()], [dated(base, other, '2026-12-12')])
        assert.deepEqual(newer.detailsOnly, [], 'сведения D+2 новее файла')
        assert.deepEqual(codes(newer), ['2:report_older'])
        assert.equal(newer.counts.detailsUpdated, undefined, 'счётчик только при записи')
        assert.deepEqual(companyRun([company()], [dated(base, other, NEWER)]).detailsOnly, [], 'сведения даты отчёта карточки, но новее файла')
      })

      it('те же сведения той же даты — не записываются: порядок ключей и null значения не имеют, дата reportDate не входит в сравнение', () => {
        const base = stored('registry', NEWER)
        const same = companyRun([company()], [dated(base, details)])
        assert.deepEqual(same.detailsOnly, [])
        assert.deepEqual(codes(same), ['2:report_older'])
        const reordered = { warnings: [], heads: [{ since: null, inn: details.heads[0].inn, name: details.heads[0].name, position: details.heads[0].position }], version: 1, lists: null }
        assert.deepEqual(companyRun([company()], [dated(base, reordered)]).detailsOnly, [], 'другой порядок ключей и лишний null — те же сведения')
        assert.equal(companyRun([company()], [dated(base, { ...details, version: 2 })]).detailsOnly.length, 1, 'иная версия — иные сведения')
        assert.equal(companyRun([company()], [dated(base, { ...details, warnings: ['х'] })]).detailsOnly.length, 1, 'иное содержание списка')
      })

      it('стандартный блок unchanged (та же дата, то же содержание): сведения без сохранённых или иные — записываются, те же — нет', () => {
        const none = companyRun([company()], [stored('company', DATE)])
        assert.equal(none.unchanged, 1)
        assert.deepEqual(none.skips, [])
        assert.deepEqual(none.counts, { rows: 1, updated: 0, unchanged: 1, skippedRows: 0, byCode: {}, detailsUpdated: 1 })
        assert.deepEqual(written(none), [[2, CARD_ID, DATE]])
        const changed = companyRun([company()], [dated(stored('company', DATE), other)])
        assert.equal(changed.unchanged, 1)
        assert.deepEqual(written(changed), [[2, CARD_ID, DATE]])
        const same = companyRun([company()], [dated(stored('company', DATE), details)])
        assert.deepEqual(same.counts, { rows: 1, updated: 0, unchanged: 1, skippedRows: 0, byCode: {} })
        assert.deepEqual(same.detailsOnly, [])
      })

      it('стандартный блок same_date_conflict (тот же день, иное содержание): новые сведения записываются отдельно, конфликт остаётся в причинах', () => {
        const res = companyRun([company(diff)], [stored('company', DATE)])
        assert.deepEqual(codes(res), ['2:same_date_conflict'])
        assert.equal(res.updates.length, 0)
        assert.deepEqual(written(res), [[2, CARD_ID, DATE]])
        assert.deepEqual(companyRun([company(diff)], [dated(stored('company', DATE), details)]).detailsOnly, [], 'те же сведения — запись не нужна')
        assert.deepEqual(codes(companyRun([company(diff)], [dated(stored('company', DATE), details)])), ['2:same_date_conflict'])
        // Отчёт карточки без блока при той же дате (так быть не должно): стандартный блок не пишем, сведения решаются по общему правилу.
        const noBlock = companyRun([company()], [{ ...stored('company', DATE), focusData: null }])
        assert.deepEqual(codes(noBlock), ['2:same_date_conflict'])
        assert.equal(noBlock.detailsOnly.length, 1)
      })

      it('стандартный блок обновляется: сведения идут тем же решением — но не затирают сохранённые новее файла и не пишутся повторно, если те же', () => {
        const older = stored('registry', '2026-12-01')
        assert.deepEqual(companyRun([company()], [older]).updates[0].focusDetails, { ...details, reportDate: DATE })
        assert.deepEqual(companyRun([company()], [older]).detailsOnly, [], 'обновляемая карточка не дублируется в «одних сведениях»')
        assert.equal(companyRun([company()], [dated(older, other, OLDER)]).updates[0].focusDetails.reportDate, DATE)
        assert.equal(companyRun([company()], [dated(older, other, NEWER)]).updates[0].focusDetails, null, 'сведения новее файла не трогаются, отчёт обновляется')
        assert.equal(companyRun([company()], [dated(older, details, DATE)]).updates[0].focusDetails, null, 'те же сведения той же даты — колонка не меняется')
      })

      it('сведений не пишут: строка без сведений, прочие причины пропуска (нет карточки, КПП, неоднозначность, ошибка строки)', () => {
        const base = stored('registry', NEWER)
        assert.deepEqual(run([fileRow()], [base]).detailsOnly, [], 'в строке реестра нет сведений')
        assert.deepEqual(companyRun([fileRow()], [base]).detailsOnly, [], 'в строке нет сведений')
        assert.deepEqual(codes(companyRun([fileRow()], [base])), ['2:report_older'])
        for (const [rows, cards, expected] of [
          [[company()], [], ['2:card_not_found']],
          [[company({ kpp: '770101001' })], [{ ...base, kpp: '770201001' }], ['2:kpp_mismatch']],
          [[company()], [base, { ...base, id: 'c0000000-0000-4000-8000-000000000002' }], ['2:card_ambiguous']],
          [[company({ errors: [{ code: 'balance_invalid', field: 'balance' }] })], [base], ['2:balance_invalid']],
        ]) {
          const res = companyRun(rows, cards)
          assert.deepEqual(codes(res), expected)
          assert.deepEqual(res.detailsOnly, [], expected[0])
          assert.equal(res.counts.detailsUpdated, undefined)
        }
      })
    })

    it('самопроверка на заведомо плохом примере: если бы вид не учитывался, реестровая выгрузка с иным содержанием дала бы same_date_conflict, а детальная — тоже', () => {
      const detailed = stored('company', DATE)
      const registryDifferent = run([fileRow(diff)], [detailed])
      assert.deepEqual(codes(registryDifferent), [], 'вид учитывается: конфликта нет')
      assert.equal(registryDifferent.unchanged, 1)
      const asIfSameKind = run([fileRow(diff)], [stored('registry', DATE)])
      assert.deepEqual(codes(asIfSameKind), ['2:same_date_conflict'], 'тот же пример при одинаковом виде — конфликт')
    })

    it('в пакете детальной выгрузки решение — по строке; ошибки строки и пропуски сверки работают как у реестровой', () => {
      const res = companyRun([company({ kpp: '770101001' })], [card({ kpp: '770201001' })])
      assert.deepEqual(codes(res), ['2:kpp_mismatch'])
      assert.deepEqual(codes(companyRun([company()], [])), ['2:card_not_found'])
    })
  })

  describe('две части расширенных сведений: карточка компании и реестр (ключ registry), у каждой своя дата', () => {
    const CARD_ID = 'c0000000-0000-4000-8000-000000000001'
    const DATE = '2026-12-10'
    const OLDER = '2026-12-09'
    const NEWER = '2026-12-11'
    const person = { position: 'Директор', name: 'Выдуман Пётр Петрович', inn: null, since: null }
    // Часть реестра, как её отдаёт разбор: ключ есть только у столбца, что есть в файле.
    const registryPart = (over = {}) => ({
      enforcement: { count: 2, amount: '1500.50' }, otherInfo: 'Выдуманная другая информация', supplierContracts: { amountRub: 120000, count: 3 },
      notes: null, warnings: [], truncated: {}, ...over,
    })
    const companyPart = (over = {}) => ({ version: 2, heads: [person], lists: [], warnings: [], truncated: {}, ...over })
    const regRow = (details = registryPart(), over = {}) => fileRow({ details, ...over })
    const compRow = (details = companyPart(), over = {}) => fileRow({ details, values: { enforcement: { count: null, amount: null }, company: { otherInfo: null } }, ...over })
    const go = (cardNow, row, kind, reportDate) => run([row], [cardNow], { kind, reportDate })
    // Как запишет базу хранилище (сам SQL проверяет focus-import-db.test.mjs): стандартный блок — из updates; часть компании заменяет всё,
    // кроме registry; часть реестра неглубоко сливается в ключ registry, записи не было — {version: 2, reportDate: null}.
    const applied = (cardNow, res, kind) => {
      const next = { ...cardNow }
      const [u] = res.updates
      if (u) Object.assign(next, { focusData: u.focusData, focusReportDate: u.focusData.source.reportDateForTest, ogrn: u.ogrn, fullName: u.fullName })
      const part = (u ?? res.detailsOnly[0])?.focusDetails
      if (part) {
        const before = next.focusDetails ?? null
        next.focusDetails = kind === 'company'
          ? { ...part, ...(before?.registry ? { registry: before.registry } : {}) }
          : { ...(before ?? { version: 2, reportDate: null }), registry: mergeRegistryPart(before?.registry, part) }
      }
      return next
    }
    const step = (cardNow, row, kind, reportDate) => {
      const res = go(cardNow, row, kind, reportDate)
      for (const u of res.updates) u.focusData.source.reportDateForTest = reportDate
      return { res, card: applied(cardNow, res, kind) }
    }

    for (const [relation, second] of [['старше', OLDER], ['той же даты', DATE], ['новее', NEWER]]) {
      it(`реестр после карточки компании, реестр ${relation}: часть реестра записывается — исп. производства, «Другая информация» и госзакупки не пропадают`, () => {
        const first = step(card(), compRow(), 'company', DATE).card
        assert.equal(first.focusData.enforcement.count, null)
        const { res, card: after } = step(first, regRow(), 'registry', second)
        assert.deepEqual(after.focusDetails.registry, { ...registryPart(), reportDate: second })
        assert.deepEqual(after.focusDetails.heads, [person], 'часть компании на месте')
        assert.equal(after.focusDetails.reportDate, DATE)
        assert.equal(after.focusDetails.version, 2)
        const expected = { [OLDER]: [0, ['2:report_older'], 1], [DATE]: [1, [], 1], [NEWER]: [0, [], 0] }[second]
        assert.deepEqual([res.unchanged, codes(res), res.counts.detailsUpdated ?? 0], expected)
        assert.equal(res.updates.length, second === NEWER ? 1 : 0)
      })

      it(`карточка компании после реестра, карточка ${relation}: часть реестра остаётся`, () => {
        const first = step(card(), regRow(), 'registry', DATE).card
        assert.deepEqual([first.focusDetails.version, first.focusDetails.reportDate], [2, null])
        const { res, card: after } = step(first, compRow(), 'company', second)
        assert.deepEqual(after.focusDetails.registry, { ...registryPart(), reportDate: DATE })
        assert.deepEqual(after.focusDetails.heads, [person], 'часть компании записана при любой дате: её ещё не было')
        assert.equal(after.focusDetails.reportDate, second)
        assert.equal(res.updates.length, second === OLDER ? 0 : 1)
        assert.equal(res.updates.length === 0 ? res.detailsOnly[0].focusDetails.registry : res.updates[0].focusDetails.registry, undefined, 'в значении части компании ключа registry нет')
        // Обратный порядок сохраняет и свои прежние значения стандартного блока: при старой карточке отчёт реестра не заменён.
        assert.equal(after.focusData.enforcement.count, second === OLDER ? 0 : null)
      })
    }

    it('часть реестра сравнивается только со своей датой: старше — нет, та же и то же — «без изменений», та же и иное — запись, новее — запись', () => {
      const stored = step(card(), regRow(), 'registry', DATE).card
      const again = go(stored, regRow(), 'registry', DATE)
      assert.deepEqual([again.unchanged, again.updates.length, again.detailsOnly.length, again.counts.detailsUpdated], [1, 0, 0, undefined])
      const changed = go(stored, regRow(registryPart({ supplierContracts: { amountRub: 1, count: 1 } })), 'registry', DATE)
      assert.deepEqual([changed.unchanged, changed.detailsOnly.length, changed.counts.detailsUpdated], [1, 1, 1])
      const older = go(stored, regRow(registryPart({ otherInfo: 'Старая' })), 'registry', OLDER)
      assert.deepEqual([codes(older), older.detailsOnly.length], [['2:report_older'], 0])
      const newer = go(stored, regRow(), 'registry', NEWER)
      assert.equal(newer.updates[0].focusDetails.reportDate, NEWER)
      // Часть компании новее не мешает части реестра старее карточки компании, но новее своей.
      const mixed = { ...stored, focusDetails: { ...stored.focusDetails, version: 2, reportDate: NEWER } }
      assert.equal(go(mixed, regRow(registryPart({ notes: 'Заметка' })), 'registry', DATE).detailsOnly.length, 1)
    })

    it('та же дата: сравнение — с результатом неглубокого слияния; пропущенный столбец ничего не меняет, пустая ячейка нового столбца — это новое значение', () => {
      const stored = step(card(), regRow(), 'registry', DATE).card
      const { otherInfo, ...less } = registryPart()
      assert.equal(go(stored, regRow(less), 'registry', DATE).detailsOnly.length, 0, 'столбца нет — прежнее значение остаётся, писать нечего')
      assert.equal(go(stored, regRow(registryPart({ sites: [] })), 'registry', DATE).detailsOnly.length, 1, 'появился столбец с пустой ячейкой')
      assert.equal(go(stored, regRow(registryPart({ taxOffice: null })), 'registry', DATE).detailsOnly.length, 1, 'null нового столбца — не «нет ключа»')
      assert.equal(go(stored, regRow(registryPart({ otherInfo: null })), 'registry', DATE).detailsOnly.length, 1, 'ячейку очистили')
    })

    it('повтор той же даты поверх записи v1 дописывает новые поля, второй повтор — «без изменений» (оба вида)', () => {
      // Карточка компании: запись версии 1 (прежний выпуск) и её стандартный блок.
      const v1 = { version: 1, reportDate: DATE, heads: [person], leasing: [], ekg: null, arbitration: { plaintiff: [], defendant: [] }, warnings: [] }
      const base = step(card(), compRow(), 'company', DATE).card
      const old = { ...base, focusDetails: v1 }
      const first = step(old, compRow(), 'company', DATE)
      assert.deepEqual([first.res.unchanged, first.res.counts.detailsUpdated], [1, 1])
      assert.equal(first.card.focusDetails.version, 2)
      assert.deepEqual(first.card.focusDetails.leasing, [], 'листа в новом файле нет — прежнее значение')
      const second = go(first.card, compRow(), 'company', DATE)
      assert.deepEqual([second.unchanged, second.detailsOnly.length, second.counts.detailsUpdated], [1, 0, undefined])
      // Реестр поверх записи v1 без части реестра: часть дописывается, стандартный блок не меняется.
      const regBase = step(card(), regRow(), 'registry', DATE).card
      const bare = { ...regBase, focusDetails: null }
      const one = step(bare, regRow(), 'registry', DATE)
      assert.deepEqual([one.res.unchanged, one.res.counts.detailsUpdated], [1, 1])
      const two = go(one.card, regRow(), 'registry', DATE)
      assert.deepEqual([two.unchanged, two.detailsOnly.length], [1, 0])
    })

    it('слияние части компании: листы, которых в новом файле нет, — из прежней части; арбитраж — по ролям; ключи «Сводки» заменяются целиком', () => {
      const prev = {
        version: 1, reportDate: OLDER, lists: ['Старый список'], fns: { year: 2025 }, finance: { years: [2025], rows: [{ code: '1600' }] },
        taxesPaid: { years: [], rows: [] }, taxDebts: null, taxBurden: null, leasing: [{ number: 'Л-1' }], licenses: [{ number: 'Ц-1' }], sro: [{ regNumber: 'С-1' }], ekg: { grade: 'A' },
        arbitration: { plaintiff: [{ number: 'А40-1' }], defendant: [{ number: 'А40-2' }] },
        truncated: { 'finance.rows': 900, 'arbitration.plaintiff': 500, 'arbitration.defendant': 700, lists: 80, licenses: 120, strings: 2, caseTexts: 9 },
        warnings: ['старое замечание'], registry: { reportDate: DATE, notes: 'не должно попасть в значение части' },
      }
      const next = { version: 2, lists: [], licenses: [], arbitration: { defendant: [] }, warnings: [], truncated: {} }
      const merged = mergeCompanyDetails(next, prev)
      assert.deepEqual(merged, {
        version: 2, lists: [], licenses: [], warnings: [],
        fns: prev.fns, finance: prev.finance, taxesPaid: prev.taxesPaid, taxDebts: null, taxBurden: null, leasing: prev.leasing, sro: prev.sro, ekg: prev.ekg,
        arbitration: { defendant: [], plaintiff: prev.arbitration.plaintiff },
        truncated: { 'finance.rows': 900, 'arbitration.plaintiff': 500, strings: 2, caseTexts: 9 },
      })
      assert.deepEqual(next, { version: 2, lists: [], licenses: [], arbitration: { defendant: [] }, warnings: [], truncated: {} }, 'вход не меняется')
      assert.deepEqual(mergeCompanyDetails(next, merged), merged, 'повторное слияние того же файла ничего не меняет')
      assert.deepEqual(mergeCompanyDetails({ version: 2 }, prev).arbitration, prev.arbitration, 'обоих листов арбитража нет')
      assert.equal('arbitration' in mergeCompanyDetails({ version: 2 }, { version: 1 }), false)
      assert.deepEqual(mergeCompanyDetails(next, null), next)
    })

    it('слияние применяется и в сверке: новая выгрузка без листа переносит его, отметки усечения тоже; стандартное правило дат — по части компании', () => {
      const prev = { version: 2, reportDate: OLDER, leasing: [{ number: 'Л-1' }], truncated: { leasing: 300 }, warnings: [] }
      const stored = { ...card(), focusDetails: { ...prev, registry: { reportDate: NEWER } } }
      const res = go(stored, compRow(), 'company', DATE)
      assert.deepEqual(res.updates[0].focusDetails, { ...companyPart(), leasing: prev.leasing, truncated: { leasing: 300 }, reportDate: DATE })
      assert.equal(go({ ...stored, focusDetails: { ...prev, reportDate: NEWER } }, compRow(), 'company', DATE).updates[0].focusDetails, null, 'часть компании новее файла')
    })

    it('перенесённые дела вместе с новыми не превышают предел части компании: у самых старых убираются тексты, повтор файла — без изменений', () => {
      const size = (v) => jsonbTextBytes({ ...v, reportDate: DATE })
      const long = 'ж'.repeat(10000) // 20 000 байт
      const cases = (prefix, month, n) => Array.from({ length: n }, (_, i) => ({
        date: `2025-${month}-${String((i % 28) + 1).padStart(2, '0')}`, number: `${prefix}-${i + 1}`, instances: long, annotation: long,
      }))
      // Прежняя часть: дела истца (старые), у двух из них тексты уже убирались раньше. Новый файл: только лист ответчика.
      const plaintiff = cases('И', '01', 60)
      for (const item of plaintiff.slice(0, 2)) Object.assign(item, { instances: null, annotation: null })
      const prev = companyPart({ reportDate: OLDER, arbitration: { plaintiff }, truncated: { caseTexts: 2 } })
      const next = companyPart({ arbitration: { defendant: cases('О', '02', 60) } })
      assert.ok(size(prev) < DETAILS_LIMITS.totalBytes && size(next) < DETAILS_LIMITS.totalBytes, 'каждая часть по отдельности в пределе')
      const stored = { ...step(card(), compRow(), 'company', OLDER).card, focusDetails: prev }
      const nextCopy = structuredClone(next)
      const prevCopy = structuredClone(prev)
      const { card: after } = step(stored, compRow(next), 'company', DATE)
      const part = after.focusDetails
      assert.deepEqual([next, prev], [nextCopy, prevCopy], 'строка разбора и прежняя часть не меняются')
      assert.ok(size(part) <= DETAILS_LIMITS.totalBytes, `часть компании в пределе: ${size(part)}`)
      assert.ok(size(part) > DETAILS_LIMITS.totalBytes - 50000, 'убрано не больше, чем нужно')
      const without = (list) => list.filter((c) => c.instances === null && c.annotation === null).length
      assert.ok(without(part.arbitration.plaintiff) > 2, 'тексты убраны у самых старых дел')
      assert.equal(without(part.arbitration.defendant), 0, 'новее — остались')
      assert.equal(part.truncated.caseTexts, without(part.arbitration.plaintiff))
      assert.equal(part.arbitration.plaintiff.length, 60, 'сами дела не пропадают')
      // Повтор того же файла той же даты: то же значение — записывать нечего.
      const again = go(after, compRow(next), 'company', DATE)
      assert.deepEqual([again.unchanged, again.detailsOnly.length], [1, 0])
      // Предел превышают и новые дела: тексты убираются и у них, счёт складывается, повтор — тоже без изменений.
      const big = companyPart({ arbitration: { defendant: cases('О', '02', 150) }, truncated: {} })
      const bigger = step(stored, compRow(big), 'company', DATE).card
      assert.ok(size(bigger.focusDetails) <= DETAILS_LIMITS.totalBytes)
      const { plaintiff: p, defendant: d } = bigger.focusDetails.arbitration
      assert.equal(without(p), 60)
      assert.ok(without(d) > 0)
      assert.equal(bigger.focusDetails.truncated.caseTexts, without(p) + without(d))
      assert.equal(go(bigger, compRow(big), 'company', DATE).detailsOnly.length, 0)
    })

    it('замечания разбора строку не пропускают и считаются в warned только у записанных; ошибка ИНН пропускает', () => {
      const warnings = [{ code: 'authorizedCapital_invalid', field: 'authorizedCapital', column: 'H' }]
      const res = run([fileRow({ warnings, row: 2 }), fileRow({ row: 3, inn: INN2 }), fileRow({ row: 4, inn: INN_IP, warnings, errors: [{ code: 'inn_invalid', field: 'inn', column: 'B' }] })],
        [card(), card({ id: 'b', inn: INN2 }), card({ id: 'c', inn: INN_IP })])
      assert.deepEqual(res.updates.map((u) => u.cardId), [CARD_ID, 'b'])
      assert.deepEqual(codes(res), ['4:inn_invalid'])
      assert.deepEqual(res.counts, { rows: 3, updated: 2, unchanged: 0, skippedRows: 1, byCode: { inn_invalid: 1 }, warned: 1 })
      // У карточки компании замечания разбора — в сведениях (details.warnings), у реестра — в row.warnings.
      const noted = companyPart({ warnings: ['Лист «Финансы» не распознан'] })
      assert.equal(go(card(), compRow(noted), 'company', DATE).counts.warned, 1)
      assert.equal(run([compRow(noted)], [card()], { kind: 'company', reportDate: DATE }).counts.warned, 1)
      assert.equal(go(card(), compRow(companyPart(), { warnings }), 'company', DATE).counts.warned, undefined)
      assert.equal(go(card(), regRow(registryPart({ warnings: ['замечание сведений'] })), 'registry', DATE).counts.warned, undefined)
      // Записаны одни сведения — тоже «записана»; без изменений и пропуск — нет.
      const stored = { ...step(card(), regRow(), 'registry', NEWER).card, focusDetails: null }
      assert.equal(go(stored, regRow(registryPart(), { warnings }), 'registry', DATE).counts.warned, 1)
      const same = step(card(), regRow(), 'registry', DATE).card
      assert.equal(go(same, regRow(registryPart(), { warnings }), 'registry', DATE).counts.warned, undefined)
      assert.equal(run([fileRow({ warnings: [] })], [card()]).counts.warned, undefined)
    })
  })

  describe('выгрузка обновляет только то, что в ней есть (row.present)', () => {
    const DATE = '2026-12-10'
    const NEWER = '2026-12-11'
    const LATEST = '2026-12-12'
    // Реестр: есть столбец — путь есть; карточка компании исполнительных производств и «Другой информации» не содержит никогда.
    const COMPANY_PATHS = FOCUS_BLOCK_PATHS.filter((p) => p !== 'company.otherInfo' && !p.startsWith('enforcement.'))
    const without = (paths, ...prefixes) => paths.filter((p) => !prefixes.some((x) => p === x || p.startsWith(`${x}.`)))
    const registryRow = (over = {}) => fileRow({
      present: [...FOCUS_BLOCK_PATHS],
      values: { enforcement: { count: 3, amount: '500.25' }, company: { otherInfo: 'Выдуманная другая информация', smeCategory: 'Малое предприятие' } },
      ...over,
    })
    const companyRow = (present = COMPANY_PATHS, values = {}) => fileRow({
      present,
      values: {
        enforcement: { count: null, amount: null },
        ...values,
        company: { otherInfo: null, ...values.company },
      },
    })
    // Пустые значения для листов и строки «Сводки», которых в файле нет, — как их отдаёт разбор.
    const bare = {
      finance: { year: null, revenue: null, netProfit: null, balance: null },
      arbitration: { defendant: { count: null, amount: null }, plaintiff: { count: null, amount: null } },
      company: { smeCategory: null },
    }
    const save = (cardNow, row, kind, reportDate) => {
      const res = run([row], [cardNow], { kind, reportDate })
      const [u] = res.updates
      return { res, card: u ? { ...cardNow, focusData: u.focusData, focusReportDate: reportDate, ogrn: u.ogrn, fullName: u.fullName } : cardNow }
    }
    const fromRegistry = () => save(card(), registryRow(), 'registry', DATE).card

    it('список путей совпадает с блоком отчёта; строка без present обновляет всё, как раньше', () => {
      const block = fromRegistry().focusData
      for (const p of FOCUS_BLOCK_PATHS) assert.notEqual(p.split('.').reduce((n, k) => n?.[k], block), undefined, p)
      assert.equal('kept' in block.source, false)
      assert.deepEqual(block.source.absent, [], 'в файле есть все поля — список отсутствовавших пуст, но есть')
      const res = save(fromRegistry(), fileRow({ values: { enforcement: { count: null, amount: null }, company: { otherInfo: null } } }), 'company', NEWER)
      assert.equal(res.card.focusData.enforcement.count, null)
      assert.equal('kept' in res.card.focusData.source, false)
      assert.deepEqual(res.card.focusData.source.absent, [])
    })

    // Происхождение перенесённых полей — из реестра даты DATE.
    const from = (paths, date = DATE, kind = 'registry') => Object.fromEntries(paths.map((path) => [path, { date, kind }]))
    const OTHER = ['company.otherInfo', 'enforcement.count', 'enforcement.amount']
    const FINANCE = ['finance.year', 'finance.revenue', 'finance.netProfit', 'finance.balance']

    it('связанные поля переносятся группой: группы покрывают весь список путей', () => {
      assert.deepEqual(FOCUS_BLOCK_GROUPS.flat(), [...FOCUS_BLOCK_PATHS])
      assert.deepEqual(FOCUS_BLOCK_GROUPS.filter((g) => g.length > 1), [
        ['company.okvedCode', 'company.okvedName'], FINANCE, ['arbitration.defendant.count', 'arbitration.defendant.amount'],
        ['arbitration.plaintiff.count', 'arbitration.plaintiff.amount'], ['enforcement.count', 'enforcement.amount'],
      ])
    })

    for (const [relation, date] of [['новее', NEWER], ['той же даты', DATE]]) {
      it(`карточка компании ${relation} поверх реестра: исп. производства и «Другая информация» остаются, отмечены в source.kept с датой реестра`, () => {
        const { res, card: after } = save(fromRegistry(), companyRow(), 'company', date)
        assert.equal(res.updates.length, 1)
        assert.deepEqual(after.focusData.enforcement, { count: 3, amount: '500.25' })
        assert.equal(after.focusData.company.otherInfo, 'Выдуманная другая информация')
        assert.deepEqual(after.focusData.source.kept, from(OTHER))
        assert.deepEqual(after.focusData.source.absent, [])
        assert.equal(after.focusData.source.kind, 'company')
        // Повтор того же файла — «без изменений».
        const again = save(after, companyRow(), 'company', date)
        assert.deepEqual([again.res.unchanged, again.res.updates.length], [1, 0])
      })
    }

    it('карточка без листов «Финансы» и «Арбитраж» и без строки МСП поверх реестра ничего из этого не стирает', () => {
      const before = fromRegistry()
      const present = without(COMPANY_PATHS, 'finance', 'arbitration', 'company.smeCategory')
      const { card: after } = save(before, companyRow(present, bare), 'company', NEWER)
      assert.deepEqual(after.focusData.finance, before.focusData.finance)
      assert.deepEqual(after.focusData.arbitration, before.focusData.arbitration)
      assert.equal(after.focusData.company.smeCategory, 'Малое предприятие')
      const { kept } = after.focusData.source
      for (const p of ['finance.revenue', 'arbitration.defendant.amount', 'company.smeCategory']) assert.deepEqual(kept[p], { date: DATE, kind: 'registry' }, p)
      assert.equal('arbitration.plaintiff.amount' in kept, false, 'пустое прежнее значение перенесённым не называется')
      assert.ok('arbitration.plaintiff.count' in kept, 'ноль — значение')
      assert.deepEqual(after.focusData.source.absent, ['arbitration.plaintiff.amount'])
    })

    it('реестр без необязательных столбцов поверх карточки компании сохраняет значения карточки', () => {
      const first = save(card(), companyRow(COMPANY_PATHS, { company: { staff: 77 } }), 'company', DATE).card
      const present = without(FOCUS_BLOCK_PATHS, 'company.staff', 'finance', 'checks')
      const { card: after } = save(first, registryRow({ present, values: { enforcement: { count: 1, amount: '10' }, checks: [], finance: bare.finance, company: { staff: null, otherInfo: null } } }), 'registry', NEWER)
      assert.equal(after.focusData.company.staff, 77)
      assert.deepEqual(after.focusData.checks, first.focusData.checks)
      assert.deepEqual(after.focusData.finance, first.focusData.finance)
      assert.deepEqual(after.focusData.enforcement, { count: 1, amount: '10' }, 'столбец есть — значение из файла')
      assert.deepEqual(after.focusData.source.kept, from(['company.staff', 'checks', ...FINANCE], DATE, 'company'), 'дата и вид выгрузки, откуда значения')
    })

    it('карточка после карточки: пропавшая строка «Сводки» — пусто, пропавший лист — прежнее, перенесённое из реестра — остаётся с той же датой', () => {
      const first = save(card(), companyRow(), 'company', DATE).card
      const present = without(COMPANY_PATHS, 'company.smeCategory', 'company.staff', 'finance')
      const { card: after } = save(first, companyRow(present, { company: { smeCategory: null, staff: null }, finance: bare.finance }), 'company', NEWER)
      assert.equal(after.focusData.company.staff, null)
      assert.deepEqual(after.focusData.finance, first.focusData.finance)
      assert.deepEqual(after.focusData.source.kept, from(FINANCE, DATE, 'company'))
      // Реестр → карточка без строки → ещё карточка без строки: значение реестра держится по source.kept, дата — реестра.
      const sparse = () => companyRow(without(COMPANY_PATHS, 'company.smeCategory'), { company: { smeCategory: null } })
      const one = save(fromRegistry(), sparse(), 'company', NEWER).card
      const two = save(one, sparse(), 'company', LATEST).card
      assert.equal(two.focusData.company.smeCategory, 'Малое предприятие')
      assert.equal(two.focusData.company.otherInfo, 'Выдуманная другая информация')
      assert.deepEqual(two.focusData.source.kept, from(['company.smeCategory', ...OTHER]))
      assert.deepEqual(two.focusData.source.kept, one.focusData.source.kept)
    })

    it('mergeFocusData не меняет входы; без прежнего блока отдаёт новый', () => {
      const next = save(card(), companyRow(), 'company', DATE).card.focusData
      const prev = fromRegistry().focusData
      const copies = structuredClone([next, prev])
      const merged = mergeFocusData(next, COMPANY_PATHS, prev, { kind: 'company', prevReportDate: DATE })
      assert.deepEqual([next, prev], copies)
      assert.equal(merged.enforcement.count, 3)
      // Без прежнего блока значения — из файла; пути, которых в файле нет и значения нет, названы в source.absent.
      const alone = mergeFocusData(next, COMPANY_PATHS, null, { kind: 'company' })
      assert.deepEqual([next, prev], copies)
      assert.deepEqual(alone.source.absent, ['company.otherInfo', 'enforcement.count', 'enforcement.amount'])
      assert.deepEqual({ ...alone, source: next.source }, next)
    })

    // Карточка компании новее, реестр старше (или той же даты): отчёт не заменяется, дописывается только то, чего в файле карточки не было.
    const bareCompany = () => companyRow(without(COMPANY_PATHS, 'finance', 'company.smeCategory'), bare)
    for (const [relation, date, code] of [['старше карточки компании', DATE, 'report_older'], ['той же даты', NEWER, null]]) {
      it(`реестр ${relation} дописывает пустые поля отчёта и полное наименование, не меняя остального; повтор ничего не пишет`, () => {
        const first = save(card(), { ...bareCompany(), fullName: null }, 'company', NEWER).card
        assert.equal(first.focusData.finance.revenue, null)
        const res = run([registryRow()], [first], { kind: 'registry', reportDate: code ? date : NEWER })
        assert.deepEqual([res.updates.length, res.gaps.length, res.counts.detailsUpdated], [0, 1, 1])
        assert.deepEqual(codes(res), code ? [`2:${code}`] : [])
        const [gap] = res.gaps
        assert.equal(gap.focusData.company.smeCategory, 'Малое предприятие')
        assert.deepEqual(gap.focusData.enforcement, { count: 3, amount: '500.25' })
        assert.deepEqual(gap.focusData.company.status, first.focusData.company.status)
        assert.equal(gap.focusData.source.kind, 'company')
        const filled = code ? date : NEWER
        for (const p of ['company.smeCategory', 'enforcement.count', 'finance.revenue']) assert.deepEqual(gap.focusData.source.kept[p], { date: filled, kind: 'registry' }, p)
        assert.equal(gap.focusData.source.absent.includes('finance.revenue'), false)
        assert.equal(gap.fullName, registryRow().fullName)
        const after = { ...first, focusData: gap.focusData, fullName: gap.fullName }
        const again = run([registryRow()], [after], { kind: 'registry', reportDate: code ? date : NEWER })
        assert.deepEqual([again.updates.length, again.gaps.length], [0, 0])
      })
    }

    it('выгрузка того же вида и выгрузка старее уже перенесённой ничего в отчёт не дописывают', () => {
      const first = save(card(), bareCompany(), 'company', NEWER).card
      assert.equal(run([bareCompany()], [first], { kind: 'company', reportDate: DATE }).gaps.length, 0)
      const filled = { ...first, focusData: run([registryRow()], [first], { kind: 'registry', reportDate: DATE }).gaps[0].focusData }
      assert.equal(run([registryRow()], [filled], { kind: 'registry', reportDate: '2026-12-09' }).gaps.length, 0)
    })

    // Карточка 12.12 с финансами и судами → карточка 16.12 без листов «Финансы» и «Арбитраж» → реестр старше.
    it('реестр старше перенесённых значений их не затирает — даже после другого, ещё более старого реестра', () => {
      const first = save(card(), companyRow(), 'company', '2026-12-12').card
      const later = save(first, companyRow(without(COMPANY_PATHS, 'finance', 'arbitration', 'company.smeCategory'), bare), 'company', '2026-12-16').card
      const carried = from([...FINANCE, 'arbitration.defendant.count', 'arbitration.defendant.amount', 'arbitration.plaintiff.count'], '2026-12-12', 'company')
      assert.deepEqual(later.focusData.source.kept, carried)
      const old = registryRow({
        values: {
          company: { otherInfo: 'Старые сведения', smeCategory: 'Микропредприятие' }, enforcement: { count: 9, amount: '9' },
          finance: { year: 2019, revenue: '1', netProfit: '1', balance: '1' },
          arbitration: { defendant: { count: 8, amount: '8' }, plaintiff: { count: 8, amount: '8' } },
        },
      })
      let current = later
      for (const date of ['2026-12-05', '2026-12-08']) {
        const [gap] = run([old], [current], { kind: 'registry', reportDate: date }).gaps
        assert.deepEqual(gap.focusData.finance, first.focusData.finance, date)
        assert.deepEqual(gap.focusData.arbitration, first.focusData.arbitration, date)
        assert.deepEqual(gap.focusData.enforcement, { count: 9, amount: '9' }, 'то, чего в карточке компании нет, дописывается')
        assert.deepEqual(gap.focusData.source.kept['finance.revenue'], { date: '2026-12-12', kind: 'company' })
        assert.deepEqual(gap.focusData.source.kept['enforcement.count'], { date, kind: 'registry' })
        current = { ...current, focusData: gap.focusData }
      }
      // Реестр той же даты, что и значения из карточки компании, их не заменяет: карточка компании полнее. Более новый — заменяет.
      const same = run([old], [current], { kind: 'registry', reportDate: '2026-12-12' }).gaps[0]
      assert.deepEqual(same.focusData.finance, first.focusData.finance)
      const fresh = run([old], [current], { kind: 'registry', reportDate: '2026-12-14' }).gaps[0]
      assert.equal(fresh.focusData.finance.revenue, '1')
      assert.deepEqual(fresh.focusData.source.kept['finance.revenue'], { date: '2026-12-14', kind: 'registry' })
    })

    it('то же значение из более свежего реестра сдвигает дату поля', () => {
      const bareCard = save(card(), bareCompany(), 'company', LATEST).card
      const [gap] = run([registryRow()], [bareCard], { kind: 'registry', reportDate: DATE }).gaps
      const [again] = run([registryRow()], [{ ...bareCard, focusData: gap.focusData, fullName: gap.fullName }], { kind: 'registry', reportDate: NEWER }).gaps
      assert.deepEqual(again.focusData.finance, gap.focusData.finance)
      assert.deepEqual(again.focusData.source.kept['finance.revenue'], { date: NEWER, kind: 'registry' })
    })

    it('более новый реестр с выручкой без года и баланса берёт всю группу финансов из файла — без смеси из двух выгрузок', () => {
      const first = save(card(), companyRow(COMPANY_PATHS, { finance: { year: 2023, revenue: '100', netProfit: '5', balance: '700' } }), 'company', DATE).card
      const partial = registryRow({
        present: without(FOCUS_BLOCK_PATHS, 'finance.year', 'finance.netProfit', 'finance.balance', 'arbitration.defendant.amount', 'company.okvedName'),
        values: {
          finance: { year: null, revenue: '200', netProfit: null, balance: null }, arbitration: { defendant: { count: 4, amount: null }, plaintiff: bare.arbitration.plaintiff },
          company: { okvedCode: '42.11', okvedName: null, otherInfo: null }, enforcement: { count: 1, amount: '1' },
        },
      })
      const { card: after } = save(first, partial, 'registry', NEWER)
      assert.deepEqual(after.focusData.finance, { year: null, revenue: '200', netProfit: null, balance: null })
      assert.deepEqual(after.focusData.arbitration.defendant, { count: 4, amount: null })
      assert.deepEqual([after.focusData.company.okvedCode, after.focusData.company.okvedName], ['42.11', null])
      assert.equal('kept' in after.focusData.source, false)
      assert.deepEqual(after.focusData.source.absent, [], 'группа есть в файле — её пути отсутствовавшими не считаются')
    })

    it('дозапись — тоже группами: группу, часть которой была в файле блока, другая выгрузка не трогает', () => {
      const present = without(COMPANY_PATHS, 'finance.year', 'finance.netProfit', 'finance.balance')
      const first = save(card(), companyRow(present, { finance: { year: null, revenue: '100', netProfit: null, balance: null }, company: { smeCategory: null } }), 'company', NEWER).card
      const [gap] = run([registryRow()], [first], { kind: 'registry', reportDate: DATE }).gaps
      assert.deepEqual(gap.focusData.finance, { year: null, revenue: '100', netProfit: null, balance: null })
      assert.equal(gap.focusData.enforcement.count, 3)
    })

    // Записи прежнего выпуска ключа source.absent (и kept) не имеют.
    const legacy = (cardNow) => {
      const source = { ...cardNow.focusData.source }
      delete source.absent
      delete source.kept
      return { ...cardNow, focusData: { ...cardNow.focusData, source } }
    }
    it('карточка компании прежнего выпуска без листов: повтор файла и реестр той же даты — финансы, суды и производства появляются', () => {
      const present = without(COMPANY_PATHS, 'finance', 'arbitration', 'company.smeCategory')
      const stored = legacy(save(card(), companyRow(present, bare), 'company', DATE).card)
      assert.equal(save(stored, companyRow(present, bare), 'company', DATE).res.unchanged, 1, 'повтор карточки компании отчёт не переписывает')
      const [gap] = run([registryRow()], [stored], { kind: 'registry', reportDate: DATE }).gaps
      assert.deepEqual(gap.focusData.finance, registryRow().values.finance)
      assert.deepEqual(gap.focusData.arbitration, registryRow().values.arbitration)
      assert.deepEqual(gap.focusData.enforcement, { count: 3, amount: '500.25' })
      assert.equal(gap.focusData.company.smeCategory, 'Малое предприятие')
      assert.equal(gap.focusData.company.status, stored.focusData.company.status, 'заполненное поле карточки не тронуто')
      assert.equal('company.status' in gap.focusData.source.kept, false)
      assert.ok(Array.isArray(gap.focusData.source.absent))
    })

    it('реестровый отчёт прежнего выпуска без source.absent карточка компании не дописывает', () => {
      const stored = legacy(save(card(), registryRow({ values: { enforcement: { count: null, amount: null }, company: { otherInfo: null, smeCategory: null } } }), 'registry', NEWER).card)
      const res = run([companyRow(COMPANY_PATHS, { company: { smeCategory: 'Малое предприятие' } })], [{ ...stored, fullName: 'Уже есть' }], { kind: 'company', reportDate: DATE })
      assert.equal(res.gaps.length, 0)
    })
  })

  describe('даты ключей части реестра, перенесённых из прежней (keptDates)', () => {
    const D1 = '2026-12-09'
    const D2 = '2026-12-10'
    const D3 = '2026-12-11'
    const first = { reportDate: D1, sites: ['old.example'], shares: ['доля'], notes: null, warnings: ['старое'], truncated: { sites: 600, 'sites.x': 3, shares: 120 } }

    it('пропущенный столбец получает прежнюю дату и отметку усечения; пришедший — выбывает из keptDates', () => {
      const second = mergeRegistryPart(first, { reportDate: D2, shares: ['новая'], warnings: [], truncated: {} })
      assert.deepEqual(second, {
        reportDate: D2, sites: ['old.example'], shares: ['новая'], notes: null, warnings: [], truncated: { sites: 600, 'sites.x': 3 }, keptDates: { sites: D1, notes: D1 },
      })
      const third = mergeRegistryPart(second, { reportDate: D3, notes: 'есть', warnings: [], truncated: {} })
      assert.deepEqual(third.keptDates, { sites: D1, shares: D2 })
      assert.deepEqual(third.truncated, { sites: 600, 'sites.x': 3 })
      assert.equal('keptDates' in mergeRegistryPart(third, { reportDate: D3, sites: [], shares: [], notes: null, warnings: [], truncated: {} }), false)
      assert.deepEqual(first.truncated, { sites: 600, 'sites.x': 3, shares: 120 }, 'вход не меняется')
    })

    it('сверка: повтор той же даты — «без изменений»; файл, подтвердивший перенесённый ключ, записывается (дата ключа меняется)', () => {
      const row = (details) => fileRow({ details: { warnings: [], truncated: {}, ...details } })
      const stored = { ...card(), focusDetails: { version: 2, reportDate: null, registry: mergeRegistryPart({ reportDate: D1, sites: ['a'], notes: null }, { reportDate: D2, notes: 'n', warnings: [], truncated: {} }) } }
      const at = (details) => run([row(details)], [{ ...stored, focusReportDate: D3 }], { reportDate: D2 }).detailsOnly
      assert.equal(at({ notes: 'n' }).length, 0)
      assert.equal(at({ notes: 'n', sites: ['a'] }).length, 1, 'значение то же, но ключ теперь подтверждён этой датой')
    })
  })

  describe('счётчики и порядок', () => {
    it('сводка: rows = updated + unchanged + пропущенные строки; причины по кодам; пропуски по номеру строки', () => {
      const same = run([fileRow()], [card()], { reportDate: '2026-12-10' }).updates[0].focusData
      const rows = [
        fileRow({ row: 2 }), // обновится
        fileRow({ row: 3, inn: INN2 }), // unchanged
        fileRow({ row: 4, inn: fakeInn10('990100077') }), // нет карточки
        fileRow({ row: 5, inn: fakeInn10('990100088'), innRaw: '99010008', errors: [{ code: 'inn_digits_lost', field: 'inn', column: 'B' }] }),
      ]
      const cards = [card({ id: 'a' }), card({ id: 'b', inn: INN2, focusReportDate: '2026-12-10', focusData: { ...same, source: { ...same.source, row: 9 } } })]
      const res = run(rows, cards)
      assert.deepEqual(res.counts, { rows: 4, updated: 1, unchanged: 1, skippedRows: 2, byCode: { card_not_found: 1, inn_digits_lost: 1 } })
      assert.deepEqual(codes(res), ['4:card_not_found', '5:inn_digits_lost'])
      assert.ok(res.counts.rows === res.counts.updated + res.counts.unchanged + res.counts.skippedRows)
    })
    it('коды сверки машинные и стабильные; нормализация реквизитов', () => {
      assert.deepEqual([...FOCUS_SKIP_CODES], ['inn_duplicate', 'card_not_found', 'card_historical_form', 'card_ambiguous', 'kpp_mismatch', 'ogrn_mismatch', 'report_older', 'same_date_conflict'])
      assert.equal(normalizeInn(' 77 02\u00a0003010 '), '7702003010')
      assert.equal(normalizeInn('  '), null)
      assert.equal(normalizeKpp(' 7701a 1001'), '7701A1001')
      assert.equal(comparableFocusData(run([fileRow()], [card()]).updates[0].focusData, { ogrn: null, fullName: null }).length > 0, true)
    })
  })
})
