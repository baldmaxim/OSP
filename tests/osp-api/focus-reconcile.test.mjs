// Сверка строк выгрузки «Контур.Фокус» с реестром (server/osp-api/src/lib/focus/reconcile.js): чистые функции, без БД.
// Обещанное (план этапа 2, §4 пп. 3–4): ИНН 10/12 с контрольной цифрой; дубли ИНН по всему файлу до исключения строк с прочими
// ошибками; точный ИНН — одна строка и одна карточка; исторические формы — только признак неоднозначности; КПП и ОГРН при заполнении
// с обеих сторон совпадают; пустой ОГРН карточки заполняется; полное наименование обновляется при непустом значении; актуальность —
// более ранняя дата пропуск, та же дата unchanged или same_date_conflict, более свежая — замена блока целиком. Все данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  FOCUS_SKIP_CODES, isHistoricalInnForm, normalizeInn, normalizeKpp, prepareRows, reconcileRows,
} from '../../server/osp-api/src/lib/focus/reconcile.js'
import { comparableFocusData } from '../../server/osp-api/src/lib/focus/focusData.js'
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
    assert.deepEqual(u.focusData.source, { fileName: 'Мои_контрагенты.xlsx', sheet: 'Список организаций', row: 7, jobId: JOB })
    assert.deepEqual(Object.keys(u), ['row', 'cardId', 'ogrn', 'fullName', 'focusData'], 'ни inn, ни kpp, ни статуса в решении нет')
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
