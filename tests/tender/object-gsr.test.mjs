// ГПР объекта — вкладка «ГПР» карточки объекта (до 11.12.2026 — «ГСР»; 11.12.2026 владелец: «ГСР и ГПР — одно и то же», одна
// вкладка на этом коде; миграции 20270315, 20270321 — № п/п и вид работ, 20270322 — ГПР «Событие 6.2» данными).
// Утилиты src/utils/objectGsr.js — даты, дерево позиций,
// полоса группы по детям (свои даты группы — сильнее), «позже срока» и столбец «Откл.» (позиция и худшее по группе),
// веха, сдвиг сроков заказчика от исходного графика и участки полосы (общее / добавлено / убрано), линия подрядчика с
// красным хвостом, шкала «Весь срок» / «Месяцы», сворачивание по уровням «1 2 3 Все» и стрелкой, история «было / стало»,
// разбор загрузки из Excel (группа — по шифру-предку через «.» и «-», повтор шифра, нет предка, без дат, веха,
// нераспознанная дата, окончание раньше начала; лист как у графика договора: № п/п, вид работ, «N по расчету», строка
// нумерации столбцов), поиск, выгрузка в Excel и обратная загрузка, порядок ↑/↓, «Сгруппировать» / «Разгруппировать»; файлы
// миграций и шлюза. Данные вымышленные (кроме проверки файла 20270322). База — object-gsr-db.test.mjs.
// Вкладка: границы кода (без браузера) и стенд в Chromium (tests/tender/ui/object-gsr-stand.js, ?gsr=…): место вкладки, ?tab=gpr,
// прежний ?tab=gsr и F5, поиск,
// нет таблиц / нет доступа / пусто, 1440 (столбцы, уровни и их запоминание, стрелка, «Позже срока» — фильтр, «Откл.»), 390 (узкие
// столбцы, «Месяцы», окно во весь экран), только просмотр, правка дат черновиком с записью в историю, «Сгруппировать», загрузка из
// Excel с предпросмотром; 15.12.2026 — цвет раздела, легенда по нарисованному, одна вертикальная прокрутка (ГПР как у владельца,
// ?gsr=big), перетаскивание шкалы мышью. GSR_SHOTS=<папка> — снимки экрана туда. Без Chromium (PSDC_BROWSER) стенд
// пропускается — это не успех.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import * as XLSX from 'xlsx'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import {
  dayOf, isoOf, fmtDay, plural, signedDays, buildGsrTree, contractorDeviation, nodePath, gsrSummary, customerSegments, lineDots,
  contractorSegments, gsrRange, gsrScale, isGroupOpen, visibleGsrRows, headerLevels, describeGsrLog, parseCellDate,
  guessGsrColumns, codeAncestors, parseGsrRows, importPayload, moveWithinSiblings, nextSortOrder, groupPlan, ungroupPlan,
  isColumnNumbersRow, gsrSearchHits, gsrSearchCount, gsrExportRows, GSR_EXPORT_HEADER, GSR_HUES, gsrSectionHues, gsrLegend,
} from '../../src/utils/objectGsr.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

// «1 Подготовка» (свои даты) → «1.1 Ограждение» (два подрядчика, один позже) → «1.1-1 Ворота» (веха);
// «2 Котлован» (подрядчик раньше, сроки сдвинуты от исходного); «3 Без дат».
const ITEMS = [
  { id: 'a', parent_id: null, sort_order: 1, code: '1', name: 'Подготовка', customer_start: '2027-01-10', customer_end: '2027-03-31' },
  { id: 'b', parent_id: 'a', sort_order: 2, code: '1.1', name: 'Ограждение', customer_start: '2027-01-10', customer_end: '2027-02-15',
    baseline_start: '2027-01-10', baseline_end: '2027-02-15' },
  { id: 'c', parent_id: 'b', sort_order: 3, code: '1.1-1', name: 'Ворота', customer_start: '2027-02-01', customer_end: null },
  { id: 'd', parent_id: null, sort_order: 4, code: '2', name: 'Котлован', customer_start: '2027-03-05', customer_end: '2027-06-10',
    baseline_start: '2027-03-01', baseline_end: '2027-05-31' },
  { id: 'e', parent_id: null, sort_order: 5, code: '3', name: 'Без дат' },
]
const CTRS = [
  { id: 'k2', item_id: 'b', sort_order: 2, counterparty_name: 'Бета-Гео', start_date: '2027-01-15', end_date: '2027-02-25', tender_label: '№ 502' },
  { id: 'k1', item_id: 'b', sort_order: 1, counterparty_name: 'Альфа-Строй', start_date: '2027-01-12', end_date: '2027-02-10', tender_label: '№ 501' },
  { id: 'k3', item_id: 'd', sort_order: 1, counterparty_name: 'Гамма-Монолит', start_date: '2027-03-10', end_date: '2027-06-01' },
  { id: 'k4', item_id: 'c', sort_order: 1, counterparty_name: 'Альфа-Строй', start_date: '2027-02-03', end_date: '2027-02-03' },
  { id: 'kx', item_id: 'нет', counterparty_name: 'Сирота', start_date: '2027-01-01', end_date: '2027-01-02' },
]

describe('ГСР объекта — даты и дерево', () => {
  it('даты — номер дня UTC; показ дд.мм.гггг; склонение и знак', () => {
    assert.equal(dayOf('2027-01-10') + 1, dayOf('2027-01-11'))
    assert.equal(dayOf('2027-03-01') - dayOf('2027-02-28'), 1)
    assert.equal(isoOf(dayOf('2028-02-29')), '2028-02-29')
    assert.equal(fmtDay(dayOf('2027-01-05')), '05.01.2027')
    assert.equal(fmtDay(null), '—')
    assert.equal(dayOf(''), null)
    assert.equal(dayOf('31.12.2027'), null)
    assert.deepEqual([1, 2, 5, 11, 21, 22, 112].map((n) => plural(n, 'день', 'дня', 'дней')), ['день', 'дня', 'дней', 'дней', 'день', 'дня', 'дней'])
    assert.deepEqual([3, -2, 0].map(signedDays), ['+3', '−2', '0'])
  })

  it('дерево: порядок по sort_order, уровни, подрядчики по порядку; подрядчик без позиции — не теряет дерево', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    assert.deepEqual(t.roots.map((n) => n.id), ['a', 'd', 'e'])
    assert.deepEqual(t.list.map((n) => `${n.id}${n.level}`), ['a0', 'b1', 'c2', 'd0', 'e0'])
    assert.deepEqual(t.byId.get('b').ctrs.map((k) => k.name), ['Альфа-Строй', 'Бета-Гео'])
    assert.deepEqual(nodePath(t.byId.get('c')).map((n) => n.code), ['1', '1.1'])
    // Группа другого объекта / удалённая / петля — позиция на верхнем уровне.
    const loop = buildGsrTree([{ id: 'x', parent_id: 'y', name: 'X' }, { id: 'y', parent_id: 'x', name: 'Y' }, { id: 'z', parent_id: 'нет', name: 'Z' }])
    assert.equal(loop.list.length, 3)
    assert.ok(loop.roots.some((n) => n.id === 'z'))
    assert.equal(loop.roots.length, 2, 'петля разорвана на одной позиции')
  })

  it('отклонения: позиция — по самому позднему подрядчику; веха — по своей дате; группа — худшее; нет подрядчика — пусто', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const b = t.byId.get('b')
    assert.equal(b.dev, 10, 'Бета-Гео 25.02 против 15.02')
    assert.equal(b.lateN, 2, 'своя линия и веха «Ворота»')
    const c = t.byId.get('c')
    assert.ok(c.isMilestone)
    assert.equal(c.due, dayOf('2027-02-01'))
    assert.equal(c.dev, 2)
    const d = t.byId.get('d')
    assert.equal(d.dev, -9, 'раньше срока')
    assert.equal(d.lateN, 0)
    const a = t.byId.get('a')
    assert.ok(a.isGroup)
    assert.equal(a.dev, 10)
    assert.equal(a.lateN, 2, 'ограждение и ворота')
    assert.equal(a.leafN, 1, 'ворота — единственная позиция без подпозиций')
    assert.equal(t.byId.get('e').dev, null)
    // Одно окончание — тоже веха (своей датой).
    const endOnly = buildGsrTree([{ id: 'm', name: 'Разрешение на ввод', customer_end: '2028-12-22' }], [{ id: 'q', item_id: 'm', end_date: '2028-12-25' }]).byId.get('m')
    assert.deepEqual([endOnly.isMilestone, fmtDay(endOnly.msDay), endOnly.dev, fmtDay(endOnly.S), fmtDay(endOnly.E)], [true, '22.12.2028', 3, '22.12.2028', '22.12.2028'])
    assert.equal(c.msDay, dayOf('2027-02-01'))
    assert.equal(b.msDay, null, 'не веха')
    assert.deepEqual(contractorDeviation(b, b.ctrs[0]), { start: 2, end: -5 })
    assert.deepEqual(contractorDeviation(b, b.ctrs[1]), { start: 5, end: 10 })
  })

  it('полоса группы: свои даты сильнее, без своих — по детям (веха — своей датой)', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const a = t.byId.get('a')
    assert.deepEqual([fmtDay(a.S), fmtDay(a.E)], ['10.01.2027', '31.03.2027'])
    assert.deepEqual([fmtDay(a.KS), fmtDay(a.KE)], ['12.01.2027', '25.02.2027'])
    const b = t.byId.get('b')
    // У «1.1» есть подпозиция — она группа; свои даты есть.
    assert.ok(b.isGroup)
    const own = buildGsrTree(ITEMS.map((r) => (r.id === 'a' ? { ...r, customer_start: null, customer_end: null } : r)), CTRS)
    assert.deepEqual([fmtDay(own.byId.get('a').S), fmtDay(own.byId.get('a').E)], ['10.01.2027', '15.02.2027'])
  })

  it('сдвиг от исходного графика и участки полосы: общее, добавлено, убрано', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const d = t.byId.get('d')
    assert.equal(d.shiftS, 4)
    assert.equal(d.shiftE, 10)
    assert.deepEqual(customerSegments(d).map((s) => `${s.kind}:${fmtDay(s.a)}-${fmtDay(s.b)}`), [
      'cut:01.03.2027-04.03.2027', 'cust:05.03.2027-31.05.2027', 'add:01.06.2027-10.06.2027'])
    assert.deepEqual(customerSegments(t.byId.get('b')).map((s) => s.kind), ['cust'], 'без сдвига — одна полоса')
    assert.deepEqual(customerSegments(t.byId.get('e')), [])
    // Подрядчик позже срока: до срока — фиолетовая, после — красная с числом дней.
    const b = t.byId.get('b')
    assert.deepEqual(contractorSegments(b, b.ctrs[1]).map((s) => `${s.kind}:${fmtDay(s.a)}-${fmtDay(s.b)}${s.days ? `+${s.days}` : ''}`), [
      'ctr:15.01.2027-15.02.2027', 'late:16.02.2027-25.02.2027+10'])
    assert.deepEqual(contractorSegments(b, b.ctrs[0]).map((s) => s.kind), ['ctr'])
    assert.deepEqual(contractorSegments(b, { s: dayOf('2027-03-01'), e: dayOf('2027-03-05') }).map((s) => s.kind), ['late'], 'начал после срока')
    assert.deepEqual(contractorSegments(b, { s: null, e: null }), [])
  })

  it('точки на концах линии — у всего срока, а не у каждого куска (15.12.2026)', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const d = t.byId.get('d')
    // Исходный кусок слева без точек; срок 05.03–10.06: точка в начале общего куска, в конце добавленного.
    assert.deepEqual(lineDots(customerSegments(d), d.cs, d.ce), ['', ' dot-s', ' dot-e'])
    const b = t.byId.get('b')
    assert.deepEqual(lineDots(customerSegments(b), b.cs, b.ce), [' dot-s dot-e'])
    assert.deepEqual(lineDots(contractorSegments(b, b.ctrs[1])), [' dot-s', ' dot-e'], 'в срок + позже: точки не на стыке')
    assert.deepEqual(lineDots(contractorSegments(b, b.ctrs[0])), [' dot-s dot-e'])
    assert.deepEqual(lineDots([]), [])
  })

  it('сводка: срок по позициям, позже срока, разных подрядчиков', () => {
    const s = gsrSummary(buildGsrTree(ITEMS, CTRS))
    assert.deepEqual([fmtDay(s.start), fmtDay(s.end), s.lateN, s.contractorsN, s.itemsN], ['01.02.2027', '10.06.2027', 2, 3, 5])
  })
})

describe('ГПР объекта — цвет раздела и легенда (15.12.2026)', () => {
  it('цвет — у раздела и всех его подпозиций, по порядку разделов, по кругу; поиск не меняет', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const h = gsrSectionHues(t)
    assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((id) => h.get(id)), [0, 0, 0, 1, 2])
    const many = buildGsrTree(Array.from({ length: GSR_HUES + 2 }, (_, i) => ({ id: `r${i}`, sort_order: i, name: `Раздел ${i}` })), [])
    assert.deepEqual([...gsrSectionHues(many).values()], [0, 1, 2, 3, 4, 5, 0, 1])
  })
  it('легенда — только нарисованное: без подрядчиков нет «Подрядчик» и «Позже срока»; «сегодня» — в пределах шкалы', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const sc = gsrScale(gsrRange(t), { mode: 'months' })
    assert.deepEqual(gsrLegend(t, sc, dayOf('2027-02-01')),
      { cust: true, group: true, ctr: true, late: true, shift: true, ms: true, today: true })
    const bare = buildGsrTree(ITEMS.filter((i) => i.id === 'e' || i.id === 'a'), [])
    assert.deepEqual(gsrLegend(bare, sc, dayOf('2030-01-01')),
      { cust: true, group: false, ctr: false, late: false, shift: false, ms: false, today: false })
    const groupsOnly = buildGsrTree([
      { id: 'g', sort_order: 1, name: 'Раздел' }, { id: 'g1', parent_id: 'g', sort_order: 2, name: 'Без дат' },
      { id: 'g2', parent_id: 'g', sort_order: 3, name: 'Этап', customer_start: '2027-01-10', customer_end: '2027-01-20' },
    ], [])
    assert.equal(gsrLegend(groupsOnly).group, true)
    assert.equal(gsrLegend(buildGsrTree([{ id: 'x', name: 'Без дат' }], [])).cust, false, 'без дат полос нет')
  })
})

describe('ГСР объекта — шкала и сворачивание', () => {
  it('«Весь срок» — в ширину дорожки, не уже 10 px на месяц; «Месяцы» — 64 px; подписи месяцев или кварталов', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    const r = gsrRange(t)
    assert.deepEqual([fmtDay(r.lo), fmtDay(r.hi)], ['10.01.2027', '10.06.2027'])
    const fit = gsrScale(r, { mode: 'fit', trackWidth: 900 })
    assert.equal(fmtDay(fit.start), '01.12.2026', 'за 10 дней до начала — с первого числа месяца')
    assert.equal(fmtDay(fit.end), '01.07.2027')
    assert.equal(fit.W, 900)
    assert.equal(Math.round(fit.x(fit.end)), 900)
    assert.equal(fit.quarters, false)
    assert.deepEqual(fit.ticks.map((x) => x.label), ['дек', 'янв', 'фев', 'мар', 'апр', 'май', 'июн'])
    assert.deepEqual(fit.years.map((y) => y.label), ['2026', '2027'])
    assert.ok(fit.width(dayOf('2027-01-01'), dayOf('2027-01-01')) >= 3, 'день — не тоньше 3 px')
    const months = gsrScale(r, { mode: 'months', trackWidth: 300 })
    assert.equal(months.W, 7 * 64)
    const long = gsrScale({ lo: dayOf('2026-06-01'), hi: dayOf('2028-12-31') }, { mode: 'fit', trackWidth: 600 })
    assert.equal(long.quarters, true, 'на месяц меньше 30 px — кварталы')
    assert.deepEqual(long.ticks.slice(0, 3).map((x) => x.label), ['II', 'III', 'IV'])
    const narrow = gsrScale({ lo: dayOf('2020-01-01'), hi: dayOf('2029-12-31') }, { mode: 'fit', trackWidth: 400 })
    assert.ok(narrow.W >= narrow.months * 10, 'не уже 10 px на месяц — дальше прокрутка')
    assert.equal(gsrScale(null), null)
  })

  it('уровни «1 2 3 Все» и стрелка у заголовка; «Позже срока» раскрывает всё и прячет остальное', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    assert.equal(headerLevels(t), 2)
    const ids = (view) => visibleGsrRows(t, view).map((n) => n.id).join('')
    assert.equal(ids({ level: 1 }), 'ade')
    assert.equal(ids({ level: 2 }), 'abde')
    assert.equal(ids({ level: null }), 'abcde')
    assert.equal(ids({ level: 1, open: new Set(['a']) }), 'abde', 'стрелка раскрыла раздел')
    assert.equal(ids({ level: null, closed: new Set(['b']) }), 'abde')
    assert.equal(ids({ level: 1, lateOnly: true }), 'abc')
    assert.equal(isGroupOpen(t.byId.get('c'), {}), false, 'не группа')
  })
})

describe('ГСР объекта — история', () => {
  it('позиция: создана (без наименования в строках), даты «было → стало», группа названием, удалена', () => {
    const add = describeGsrLog({ entity: 'item', action: 'insert', item_label: '1.1 Ограждение',
      changes: { code: { old: null, new: '1.1' }, name: { old: null, new: 'Ограждение' }, customer_end: { old: null, new: '2027-02-15' },
        parent_id: { old: null, new: 'a' }, _parent: { old: null, new: '1 Подготовка' } } })
    assert.deepEqual(add, { title: 'Позиция добавлена', subject: '1.1 Ограждение', lines: ['Шифр: «1.1»', 'Окончание заказчика: 15.02.2027', 'Группа: «1 Подготовка»'] })
    const upd = describeGsrLog({ entity: 'item', action: 'update', item_label: '2 Котлован',
      changes: { customer_end: { old: '2027-05-31', new: '2027-06-10' }, parent_id: { old: 'a', new: null }, _parent: { old: null, new: null } } })
    assert.deepEqual(upd.lines, ['Окончание заказчика: 31.05.2027 → 10.06.2027', 'Группа: (удалена) → верхний уровень'])
    assert.equal(describeGsrLog({ entity: 'item', action: 'delete', item_label: '1 Подготовка', changes: { name: { old: 'Подготовка', new: null } } }).title, 'Позиция удалена')
  })

  it('подрядчик и загрузка: кто и какой позиции; удалённый контрагент — название сохранено', () => {
    const upd = describeGsrLog({ entity: 'contractor', action: 'update', contractor_label: 'Альфа-Строй · № 501', item_label: '1.1 Ограждение',
      changes: { end_date: { old: '2027-02-25', new: '2027-03-05' } } })
    assert.deepEqual(upd, { title: 'Подрядчик изменён', subject: 'Альфа-Строй · № 501 · позиция 1.1 Ограждение', lines: ['Окончание: 25.02.2027 → 05.03.2027'] })
    const gone = describeGsrLog({ entity: 'contractor', action: 'update', changes: { counterparty_id: { old: 'x', new: null } } })
    assert.deepEqual(gone.lines, ['Контрагент удалён из реестра — название сохранено'])
    assert.deepEqual(describeGsrLog({ entity: 'import', action: 'import', changes: { items: 236, groups: 21, source: 'ГСР.xlsx' } }),
      { title: 'Загрузка ГПР из Excel', subject: '', lines: ['Позиций: 236, из них групп: 21', 'Файл: «ГСР.xlsx»'] })
  })
})

describe('ГСР объекта — загрузка из Excel', () => {
  it('даты ячеек: Date, число Excel, дд.мм.гггг, дд.мм.гг, ISO; не дата — пусто', () => {
    assert.equal(fmtDay(parseCellDate(new Date(2027, 0, 10))), '10.01.2027')
    assert.equal(fmtDay(parseCellDate(46397)), '10.01.2027')
    assert.equal(fmtDay(parseCellDate('10.01.2027')), '10.01.2027')
    assert.equal(fmtDay(parseCellDate('10.01.27')), '10.01.2027')
    assert.equal(fmtDay(parseCellDate('2027-01-10')), '10.01.2027')
    assert.equal(fmtDay(parseCellDate('15.04.2028 г.')), '15.04.2028')
    assert.equal(parseCellDate('31.02.2027'), null)
    assert.equal(parseCellDate('после ДС'), null)
    assert.equal(parseCellDate(12), null)
    assert.equal(parseCellDate(''), null)
  })

  it('шифр-предок через «.» и «-»; заголовки находятся по названиям', () => {
    assert.deepEqual(codeAncestors('06.03.01.01-6'), ['06.03.01.01', '06.03.01', '06.03', '06'])
    assert.deepEqual(codeAncestors('06.02-14'), ['06.02', '06'])
    assert.deepEqual(codeAncestors('7'), [])
    const rows = [['ГСР'], [], ['№', 'Шифр', 'Наименование работ', 'Начало', 'Окончание']]
    assert.deepEqual(guessGsrColumns(rows), { headerRow: 2, pos_no: 0, work_type: null, code: 1, name: 2, start: 3, end: 4 },
      '«№» — номер по порядку, шифр — «Шифр»')
    assert.equal(guessGsrColumns([['a', 'b']]), null)
  })

  it('разбор: группы по ближайшей строке выше, повтор шифра, нет предка, без дат, веха, ошибки', () => {
    const rows = [
      ['Шифр', 'Наименование', 'Начало', 'Окончание'],
      ['01', 'Подготовительный период', '10.01.2027', '31.03.2027'],
      ['01.01', 'Передача площадки', '10.01.2027', ''],
      ['01.02', 'Ограждение', 46397, '15.02.2027'],
      ['01.02-1', 'Ворота', '01.02.2027', '05.02.2027'],
      ['', '', '', ''],
      ['02', 'Котлован', '01.03.2027', '31.05.2027'],
      ['02.01', 'Шпунт (первая очередь)', '01.03.2027', '20.03.2027'],
      ['02.01', 'Шпунт (вторая очередь)', '21.03.2027', '10.04.2027'],
      ['02.01-1', 'Обвязка второй очереди', '11.04.2027', '20.04.2027'],
      ['05.03', 'Без группы в файле', '01.04.2027', '30.04.2027'],
      ['03', 'Благоустройство', '', ''],
      ['04', 'Сети', 'по графику', '30.09.2027'],
    ]
    const res = parseGsrRows(rows, guessGsrColumns(rows))
    assert.deepEqual(res.errors, [])
    const by = Object.fromEntries(res.items.map((i) => [i.name, i]))
    assert.equal(by['Передача площадки'].parent_key, by['Подготовительный период'].key)
    assert.equal(by['Передача площадки'].end, null, 'веха')
    assert.equal(by['Ограждение'].start, '2027-01-10', 'число Excel')
    assert.equal(by['Ворота'].parent_key, by['Ограждение'].key, 'суффикс через дефис')
    assert.equal(by['Обвязка второй очереди'].parent_key, by['Шпунт (вторая очередь)'].key, 'повтор шифра — ближайшая строка выше')
    assert.equal(by['Шпунт (вторая очередь)'].parent_key, by['Котлован'].key)
    assert.equal(by['Без группы в файле'].parent_key, null, 'нет предка — верхний уровень')
    assert.equal(by['Сети'].start, null)
    assert.deepEqual(res.warnings, [
      'Строка 9: шифр «02.01» повторяется',
      'Строка 12: сроки не заданы',
      'Строка 13: дата не распознана — оставлена пустой',
    ])
    assert.deepEqual(res.stats, { items: 11, groups: 4, milestones: 2, noDates: 1, topLevel: 5 }, 'веха — и одно окончание («Сети»)')
    assert.equal(res.items[0].key, 'r2', 'ключ — номер строки листа')
    assert.deepEqual(Object.keys(importPayload(res.items)[0]), ['key', 'parent_key', 'pos_no', 'work_type', 'code', 'name', 'start', 'end'])
    const bad = parseGsrRows([['Наименование', 'Начало', 'Окончание'], ['Стены', '10.02.2027', '01.02.2027'], ['', '01.01.2027', '']],
      guessGsrColumns([['Наименование', 'Начало', 'Окончание']]))
    assert.deepEqual(bad.errors, ['Строка 2: окончание раньше начала', 'Строка 3: есть сроки, нет наименования'])
    assert.deepEqual(parseGsrRows([], null).errors, ['Не найден столбец «Наименование»'])
  })

  it('лист как у графика договора: «№ п/п | Вид работ | N по расчету | Наименование работ, включая … | Начало | Окончание», нумерация столбцов пропущена', () => {
    // Вымышленный график в разметке Приложения 3 к ДГП: «№ п/п» — числом Excel («1.1»), строка «1 … 6» под шапкой, подписи внизу.
    const rows = [
      [null, null, null, null, null, 'Приложение 3'],
      ['График строительных работ'],
      [],
      ['№ п/п', 'Вид работ', 'N по расчету стоимости Строительных работ', 'Наименование работ, включая Материалы и Оборудование', 'Начало', 'Окончание'],
      [],
      [1, 2, 3, 4, 5, 6],
      [1.1, null, null, 'Передача площадки', serial('2027-01-11'), null],
      [1, null, '01', 'Подготовительный период', serial('2027-01-11'), serial('2027-06-30')],
      [2, '01.01', '01.01', 'Ограждение площадки', serial('2027-01-11'), serial('2027-02-15')],
      [3, null, '01.01-1', 'Ворота  и  калитки', serial('2027-02-01'), serial('2027-02-10')],
      [4, '02', '02.01', 'Без группы в файле', null, null],
      [],
      [null, 'Генподрядчик:', null, null, 'Заказчик:'],
      [null, '_____________ Иванов', null, null, '_____________ Петров'],
    ]
    const cols = guessGsrColumns(rows)
    assert.deepEqual(cols, { headerRow: 3, pos_no: 0, work_type: 1, code: 2, name: 3, start: 4, end: 5 })
    assert.equal(isColumnNumbersRow(rows[5]), true)
    assert.equal(isColumnNumbersRow([1, 'Подготовка', 3]), false)
    const res = parseGsrRows(rows, cols)
    assert.deepEqual(res.errors, [])
    assert.deepEqual(res.items.map((i) => [i.pos_no, i.work_type, i.code, i.name]), [
      ['1.1', null, null, 'Передача площадки'],
      ['1', null, '01', 'Подготовительный период'],
      ['2', '01.01', '01.01', 'Ограждение площадки'],
      ['3', null, '01.01-1', 'Ворота и калитки'],
      ['4', '02', '02.01', 'Без группы в файле'],
    ], 'строка нумерации и подписи — не позиции')
    assert.equal(res.items[3].parent_key, res.items[2].key)
    assert.equal(res.items[2].parent_key, res.items[1].key)
    assert.equal(res.items[0].end, null, 'веха')
    assert.equal(importPayload(res.items)[2].pos_no, '2')
  })
})

describe('ГПР объекта — поиск и выгрузка в Excel (из прежней «ГПР»)', () => {
  const POS = ITEMS.map((r, i) => ({ ...r, pos_no: String(i + 1), work_type: r.code === '2' ? '02' : null }))
  it('поиск по № п/п, шифру, виду работ и наименованию; путь к найденной раскрыт, «ё» = «е»', () => {
    const tree = buildGsrTree(POS, CTRS)
    assert.equal(gsrSearchHits(tree, '  '), null, 'пустой запрос — поиска нет')
    const names = (q, view = {}) => visibleGsrRows(tree, { level: 1, ...view, query: q }).map((n) => n.name)
    assert.deepEqual(names('ворота'), ['Подготовка', 'Ограждение', 'Ворота'], 'найдено глубоко — путь раскрыт и при уровне 1')
    assert.deepEqual(names('3'), ['Подготовка', 'Ограждение', 'Ворота', 'Без дат'], '№ 3 и шифр «3»')
    assert.deepEqual(names('02'), ['Котлован'], 'вид работ')
    assert.deepEqual(names('ОГРАЖДЕНИЕ'), ['Подготовка', 'Ограждение'], 'совпала группа — подпозиции по уровню, раскрываются стрелкой')
    assert.deepEqual(names('нет такого'), [])
    assert.equal(gsrSearchCount(tree, 'ограждение'), 1)
    assert.deepEqual(names('котлован', { lateOnly: true }), [], '«Позже срока» действует и при поиске')
  })

  it('выгрузка: шапка, порядок дерева, даты числами Excel; файл загружается обратно теми же № п/п, шифрами и сроками', () => {
    const tree = buildGsrTree(POS, CTRS)
    const rows = gsrExportRows(tree)
    assert.deepEqual(rows[0], GSR_EXPORT_HEADER)
    assert.deepEqual(rows.slice(1).map((r) => r[3]), ['Подготовка', 'Ограждение', 'Ворота', 'Котлован', 'Без дат'])
    const fence = rows[2]
    assert.deepEqual(fence.slice(0, 7), ['2', null, '1.1', 'Ограждение', serial('2027-01-10'), serial('2027-02-15'), 2])
    assert.match(fence[9], /Альфа-Строй · № 501 · 12\.01\.2027–10\.02\.2027\nБета-Гео · № 502/)
    assert.equal(fence[10], 10, 'Откл. — дней')
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'ГПР')
    const back = XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' })
    const sheet = XLSX.utils.sheet_to_json(back.Sheets['ГПР'], { header: 1, raw: true, defval: null, blankrows: true })
    const res = parseGsrRows(sheet, guessGsrColumns(sheet))
    assert.deepEqual(res.errors, [])
    assert.deepEqual(res.items.map((i) => [i.pos_no, i.code, i.name, i.start, i.end]),
      POS.map((r) => [r.pos_no, r.code, r.name, r.customer_start ?? null, r.customer_end ?? null]))
    assert.equal(res.items.find((i) => i.code === '1.1-1').parent_key, res.items.find((i) => i.code === '1.1').key, 'группы — по шифрам')
  })
})

describe('ГСР объекта — порядок и группировка', () => {
  it('↑/↓ меняет местами соседей; повторы порядка — перенумерация; край — ничего', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    assert.deepEqual(moveWithinSiblings(t, 'd', -1), [{ id: 'd', sort_order: 1 }, { id: 'a', sort_order: 4 }])
    assert.deepEqual(moveWithinSiblings(t, 'a', -1), [])
    assert.deepEqual(moveWithinSiblings(t, 'c', 1), [])
    const dup = buildGsrTree([{ id: 'p', name: 'P', sort_order: 0 }, { id: 'q', name: 'Q', sort_order: 0 }, { id: 'r', name: 'R', sort_order: 0 }])
    assert.deepEqual(moveWithinSiblings(dup, 'r', -1), [{ id: 'p', sort_order: 1 }, { id: 'r', sort_order: 2 }, { id: 'q', sort_order: 3 }])
    assert.equal(nextSortOrder(t), 6)
    assert.equal(nextSortOrder(t, 'b'), 4)
  })

  it('«Сгруппировать» — соседи одной группы, на месте первого; разные группы — отказ; «Разгруппировать» — дети на место группы', () => {
    const t = buildGsrTree(ITEMS, CTRS)
    assert.deepEqual(groupPlan(t, ['e', 'd']), { parentId: null, sortOrder: 4, ids: ['d', 'e'] })
    assert.deepEqual(groupPlan(t, ['b', 'd']), { error: 'Сгруппировать можно позиции одной группы' })
    assert.deepEqual(groupPlan(t, []), { error: 'Выберите позиции' })
    // Ветка в 8 уровней: сгруппировать её корень — девятый уровень у самой глубокой подпозиции.
    const chain = buildGsrTree(Array.from({ length: 8 }, (_, k) => ({ id: `L${k}`, parent_id: k ? `L${k - 1}` : null, name: `Уровень ${k + 1}` })))
    assert.deepEqual(groupPlan(chain, ['L0']), { error: 'Не больше 8 уровней вложенности' })
    assert.deepEqual(groupPlan(chain, ['L1']), { error: 'Не больше 8 уровней вложенности' })
    const seven = buildGsrTree(Array.from({ length: 7 }, (_, k) => ({ id: `L${k}`, parent_id: k ? `L${k - 1}` : null, name: `Уровень ${k + 1}` })))
    assert.deepEqual(groupPlan(seven, ['L0']), { parentId: null, sortOrder: 0, ids: ['L0'] })
    assert.deepEqual(ungroupPlan(t, 'a'), [
      { id: 'b', parent_id: null, sort_order: 1 }, { id: 'd', parent_id: null, sort_order: 2 }, { id: 'e', parent_id: null, sort_order: 3 }])
    assert.deepEqual(ungroupPlan(t, 'b'), [{ id: 'c', parent_id: 'a', sort_order: 1 }])
    assert.deepEqual(ungroupPlan(t, 'e'), [], 'не группа')
  })
})

describe('ГПР объекта — миграции 20270321 (№ п/п, вид работ) и 20270322 (ГПР «Событие 6.2»)', () => {
  it('20270321: обе линии, проверки и откаты; колонки с пределами, триггер, история и загрузка знают поля; откат данные не удаляет', () => {
    const sb = read('supabase/migrations/20270321_object_gpr_positions.sql')
    const ya = read('migration/yandex/20270321_object_gpr_positions.sql')
    for (const s of [sb, ya]) {
      assert.match(s, /ADD COLUMN IF NOT EXISTS pos_no text/)
      assert.match(s, /ADD COLUMN IF NOT EXISTS work_type text/)
      assert.match(s, /CHECK \(length\(pos_no\) <= 50\)/)
      assert.match(s, /NEW\.pos_no := nullif\(btrim\(NEW\.pos_no\), ''\)/)
      assert.match(s, /v_fields := ARRAY\['pos_no', 'work_type', 'code'/)
      assert.match(s, /v_row\.v ->> 'pos_no', v_row\.v ->> 'work_type'/)
      assert.match(s, /IF NOT public\.is_admin\(\) THEN/, 'загрузка — только администратор')
    }
    assert.match(sb, /^BEGIN;$/m)
    assert.doesNotMatch(ya.replace(/--.*$/gm, ''), /\b(BEGIN|COMMIT);|\b(TO|FROM)\s+(PUBLIC\s*,\s*)?(anon|authenticated|service_role)\b/i)
    for (const f of ['migration/yandex/20270321_object_gpr_positions.check.sql', 'migration/backup/checks/20270321.sql',
      'migration/rollback/20270321_object_gpr_positions_rollback.sql', 'migration/rollback/20270321_object_gpr_positions_yandex_rollback.sql']) {
      assert.ok(fs.existsSync(path.join(ROOT, f)), f)
    }
    for (const f of ['migration/rollback/20270321_object_gpr_positions_rollback.sql', 'migration/rollback/20270321_object_gpr_positions_yandex_rollback.sql']) {
      assert.doesNotMatch(read(f).replace(/--.*$/gm, ''), /DROP (TABLE|COLUMN)/i, `${f}: данные остаются`)
    }
  })

  it('20270322: только Яндекс; объект 6.2 и пустой ГПР — условие записи; 236 позиций, № 66 — 19-й этаж; ни номера договора, ни сторон', () => {
    const ya = read('migration/yandex/20270322_object_gpr_6_2.sql')
    assert.ok(!fs.existsSync(path.join(ROOT, 'supabase/migrations/20270322_object_gpr_6_2.sql')), 'только база Яндекса')
    assert.doesNotMatch(ya.replace(/--.*$/gm, ''), /\b(BEGIN|COMMIT);/)
    assert.match(ya, /v_object constant uuid := 'b36691aa-3be5-4be1-9d95-51b66da602e1'/)
    assert.match(ya, /IF NOT EXISTS \(SELECT 1 FROM public\.objects o WHERE o\.id = v_object\) THEN[\s\S]{0,80}RETURN;/)
    assert.match(ya, /IF EXISTS \(SELECT 1 FROM public\.object_gsr_items i WHERE i\.object_id = v_object\) THEN[\s\S]{0,80}RETURN;/)
    assert.match(ya, /set_config\('osp\.object_gsr_import', 'on', true\)/, 'построчной истории нет — как у загрузки')
    const json = /\$gpr\$([\s\S]*)\$gpr\$/.exec(ya)[1]
    const rows = JSON.parse(json)
    assert.equal(rows.length, 236)
    const keys = new Set()
    for (const [key, parent, , , , name] of rows) {
      assert.ok(!parent || keys.has(parent), `${key}: группа раньше подпозиции`)
      assert.ok(name && name.trim() === name, key)
      keys.add(key)
    }
    assert.deepEqual(rows.find((r) => r[2] === '66').slice(2), ['66', null, '06.02-24', 'Монтаж облицовки на 19-м этаже (жилая часть)', '2028-01-24', '2028-02-22'])
    assert.equal(rows.filter((r) => /на 17-м этаже \(жилая/.test(r[5])).length, 1, '17-й этаж — только № 64')
    // Без договора, сторон и подписантов (решение владельца 11.12) — по форме, без самих значений в тесте (репозиторий публичный):
    // строки графика — ровно 8 полей (ключи, № п/п, вид работ, шифр, наименование, даты); вне строк и в них — ни номера
    // договора, ни организаций, ни должностей, ни фамилий с инициалами. Шаблон ловит все 5 строк шапки и подписей исходного
    // Приложения 3 и ни одной строки графика («КПП» там — пост охраны, поэтому не в списке).
    for (const r of rows) {
      assert.equal(r.length, 8, String(r[0]))
      assert.ok(r.slice(6).every((d) => d === null || /^\d{4}-\d{2}-\d{2}$/.test(d)), String(r[0]))
    }
    const NOT_SCHEDULE = /(^|[^А-Яа-яЁё])(ООО|АО|ПАО|ЗАО|ИНН|ОГРН)(?=[^А-Яа-яЁё]|$)|ПД-\d|№\s*\d{5,}|директор|М\.\s?П\.|[А-ЯЁ][а-яё]+\s+[А-ЯЁ]\.\s?[А-ЯЁ]\.|[А-ЯЁ]\.\s?[А-ЯЁ]\.\s?[А-ЯЁ][а-яё]+/
    for (const sample of ['к Договору подряда № ПД-00012345', 'ООО «Пример»', 'Генеральный директор', 'Иванов И. И.', 'И.И. Иванов']) {
      assert.match(sample, NOT_SCHEDULE, `шаблон ловит «${sample}»`)
    }
    assert.doesNotMatch(ya, NOT_SCHEDULE, 'без договора, сторон и подписантов')
    assert.ok(fs.existsSync(path.join(ROOT, 'migration/yandex/20270322_object_gpr_6_2.check.sql')))
    const rb = read('migration/rollback/20270322_object_gpr_6_2_yandex_rollback.sql')
    assert.match(rb, /уже правили после миграции — откат отменён/, 'откат не удаляет чужую работу')
  })
})

describe('ГСР объекта — миграции и шлюз', () => {
  it('обе линии миграций, проверки и откаты на месте; Яндекс — без ролей Supabase и BEGIN', () => {
    const sb = read('supabase/migrations/20270315_object_gsr.sql')
    const ya = read('migration/yandex/20270315_object_gsr.sql')
    for (const s of [sb, ya]) {
      for (const name of ['object_gsr_items', 'object_gsr_contractors', 'object_gsr_log', 'object_gsr_import', 'object_gsr_log_write']) assert.match(s, new RegExp(name))
      assert.match(s, /osp_can\(''objects'', ''view''\)/)
      assert.match(s, /SELECT public\.is_admin\(\)\) AND/)
    }
    assert.match(sb, /^BEGIN;$/m)
    assert.doesNotMatch(ya.replace(/--.*$/gm, ''), /\b(BEGIN|COMMIT);|\b(TO|FROM)\s+(PUBLIC\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.match(ya, /FORCE ROW LEVEL SECURITY/)
    assert.match(ya, /^-- osp:allow rpc object_gsr_import authenticated$/m)
    assert.match(ya, /^-- osp:allow table object_gsr_log authenticated=select$/m)
    for (const f of ['migration/yandex/20270315_object_gsr.check.sql', 'migration/backup/checks/20270315.sql',
      'migration/rollback/20270315_object_gsr_rollback.sql', 'migration/rollback/20270315_object_gsr_yandex_rollback.sql']) {
      assert.ok(fs.existsSync(path.join(ROOT, f)), f)
    }
    assert.doesNotMatch(read('migration/rollback/20270315_object_gsr_rollback.sql'), /DROP TABLE/i, 'откат данные не удаляет')
    assert.doesNotMatch(read('migration/rollback/20270315_object_gsr_yandex_rollback.sql'), /DROP TABLE/i)
  })

  it('шлюз: читает «Объекты», пишет администратор, история — только чтение; кабинет подрядчика ГСР не видит', () => {
    const allow = JSON.parse(read('server/osp-api/src/data/allow.json'))
    const sections = JSON.parse(read('server/osp-api/src/data/db-sections.json'))
    assert.deepEqual(allow.tables.object_gsr_items, { authenticated: ['delete', 'insert', 'select', 'update'] })
    assert.deepEqual(allow.tables.object_gsr_log, { authenticated: ['select'] })
    assert.deepEqual(allow.rpc.object_gsr_import, ['authenticated'])
    for (const t of ['object_gsr_items', 'object_gsr_contractors']) {
      assert.deepEqual(sections.tables[t].select, [{ any: [['objects', 'view']] }])
      assert.deepEqual([sections.tables[t].insert, sections.tables[t].update, sections.tables[t].delete], ['admin', 'admin', 'admin'])
    }
    assert.deepEqual([sections.tables.object_gsr_log.insert, sections.tables.object_gsr_log.update, sections.tables.object_gsr_log.delete], ['none', 'none', 'none'])
    assert.equal(sections.rpc.object_gsr_import.call, 'admin')
    for (const f of ['allow-contractor.json', 'allow-self-contractor.json']) {
      const p = path.join(ROOT, 'server/osp-api/src/data', f)
      if (fs.existsSync(p)) assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /object_gsr/, f)
    }
  })
})

// ── Вкладка (этап «вкладка», 10.12.2026) ─────────────────────────────────────────────────────────────
describe('ГПР объекта — вкладка: границы кода', () => {
  it('одна вкладка «ГПР» между «Смета» и «Площади»; ?tab=gsr ведёт в неё; код — своим чанком, Excel — только по нажатию', () => {
    const page = read('src/pages/ObjectDetailPage.jsx')
    assert.match(page, /const OBJECT_TABS = \[[^\]]*'estimate', 'gpr', 'areas'\]/)
    assert.match(page, /const OBJECT_TAB_ALIASES = \{ gsr: 'gpr' \}/)
    const iEstimate = page.indexOf("setActiveTab('estimate')")
    const iGpr = page.indexOf("setActiveTab('gpr')")
    const iAreas = page.indexOf("setActiveTab('areas')")
    assert.ok(iEstimate > 0 && iEstimate < iGpr && iGpr < iAreas, 'кнопки: Смета, ГПР, Площади')
    assert.equal(page.indexOf("setActiveTab('gsr')"), -1)
    assert.match(page, /const ObjectGsrTab = lazy\(\(\) => import\('\.\.\/components\/objectGsr\/ObjectGsrTab'\)\)/)
    assert.match(page, /<Suspense[\s\S]{0,200}<ObjectGsrTab objectId=\{objectId\} objectName=\{object\.name\} \/>/)
    assert.doesNotMatch(page, /from '\.\.\/components\/objectGsr\//, 'статического импорта вкладки нет')
    const dir = path.join(ROOT, 'src/components/objectGsr')
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsx'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      assert.doesNotMatch(src, /@supabase|supabaseClient|window\.open/, f)
      assert.doesNotMatch(src, /from 'xlsx'/, `${f}: xlsx — только динамически`)
      if (!['ObjectGsrImportDialog.jsx', 'ObjectGsrTab.jsx'].includes(f)) assert.doesNotMatch(src, /import\('xlsx'\)/, `${f}: xlsx — только при загрузке и выгрузке`)
    }
    assert.match(read('src/components/objectGsr/ObjectGsrImportDialog.jsx'), /await import\('xlsx'\)/)
    assert.match(read('src/components/objectGsr/ObjectGsrTab.jsx'), /async function exportGsrExcel[\s\S]{0,120}await import\('xlsx'\)/, 'выгрузка — по нажатию')
    assert.match(read('src/components/objectGsr/ObjectGsrTab.jsx'), /lazy\(\(\) => import\('\.\/ObjectGsrImportDialog'\)\)/)
    assert.match(read('src/components/objectGsr/ObjectGsrItemDialog.jsx'), /lazy\(\(\) => import\('\.\/ObjectGsrContractorForm'\)\)/)
  })

  it('значки — SVG из ActionIcons, без эмодзи; даты в окнах — черновиком (запись по «Сохранить»)', () => {
    const dir = path.join(ROOT, 'src/components/objectGsr')
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsx'))) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /\p{Extended_Pictographic}/u, `${f}: эмодзи`)
    }
    const item = read('src/components/objectGsr/ObjectGsrItemDialog.jsx')
    assert.doesNotMatch(item, /type="date"[^>]*onChange=\{\(e\) => update/, 'дата не пишется в базу из onChange')
    assert.match(item, /setVal\('customer_end', e\.target\.value\)/)
  })
})

const launch = browserLaunchOptions()
const OBJECT = 'obj-gsr'
const SHOTS = process.env.GSR_SHOTS || ''
const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569

function gsrWorkbook(rows) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['ГСР (вымышленный)'], [], ['Шифр', 'Наименование работ', 'Начало', 'Окончание'], ...rows]), 'ГСР')
  return { name: 'ГСР пример.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }
}

describe('ГСР объекта — вкладка (стенд)', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // route — адрес внутри приложения (прямая ссылка), query — режим стенда; ждём состояние вкладки (data-gsr-state).
  async function open({ query = 'gsr=sample', route = `/general/objects/${OBJECT}?tab=gsr`, viewport = { width: 1440, height: 1000 }, state = 'ready' } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', viewport })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=${encodeURIComponent(route)}&latency=0&${query}`)
    if (state) {
      const ready = (timeout) => page.locator(`.gsr-tab[data-gsr-state="${state}"]`).waitFor({ timeout })
      try {
        await ready(60000)
      } catch {
        // Vite на загруженной машине иногда не отдаёт модуль страницы — одна перезагрузка; настоящая ошибка вкладки повторится.
        errors.length = 0
        await page.reload()
        await ready(90000)
      }
    }
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  // Наименование строки — без № п/п впереди и счётчика позиций свёрнутой группы.
  const names = (page) => page.locator('.gsr-row .gsr-nm').evaluateAll((els) => els.map((e) => [...e.childNodes]
    .filter((x) => x.nodeType === 3).map((x) => x.textContent).join('').trim()))
  const rowCount = (page, n) => page.waitForFunction((k) => document.querySelectorAll('.gsr-row').length === k, n)
  const dialog = (page) => page.locator('.gsr-modal[role="dialog"]').last()
  const level = (page, label) => page.locator('.gsr-seg[aria-label="Уровни заголовков"] button', { hasText: new RegExp(`^${label}$`) }).click()
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }) }

  it('одна вкладка «ГПР» между «Смета» и «Площади»; кнопка, ?tab=gpr, прежний ?tab=gsr и F5', async () => {
    const { page, errors, close } = await open({ route: `/general/objects/${OBJECT}`, state: null })
    try {
      await page.locator('.tabs .tab').first().waitFor({ timeout: 120000 })
      const tabs = await page.locator('.tabs .tab').allTextContents().then((t) => t.map((s) => s.trim()))
      assert.deepEqual(tabs, ['Информация', 'Документы', 'Гарантия', 'Гарантийные удержания', 'Смета', 'ГПР', 'Площади'])
      assert.equal(await page.locator('.gsr-tab').count(), 0, 'без ?tab=gpr вкладка не грузится')
      await page.locator('.tabs .tab', { hasText: /^ГПР$/ }).click()
      await page.locator('.gsr-tab[data-gsr-state="ready"]').waitFor()
      assert.equal(await page.locator('.gpr-root').count(), 0, 'прежней «ГПР» нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    for (const tab of ['gpr', 'gsr']) {
      const direct = await open({ route: `/general/objects/${OBJECT}?tab=${tab}` })
      try {
        assert.match(await direct.page.locator('.tabs .tab.active').innerText(), /ГПР/, tab)
        await direct.page.reload()
        await direct.page.locator('.gsr-tab[data-gsr-state="ready"]').waitFor({ timeout: 120000 })
        assert.match(await direct.page.locator('.tabs .tab.active').innerText(), /ГПР/, `${tab}: после F5`)
        assert.deepEqual(direct.errors, [])
      } finally {
        await direct.close()
      }
    }
  })

  it('поиск: по № п/п и названию — путь раскрыт, счётчик; «нет» — пусто; очистка возвращает уровень', async () => {
    const { page, errors, close } = await open()
    try {
      const before = await names(page)
      await page.fill('.gsr-search input', 'фундаментная')
      await page.waitForFunction(() => document.querySelector('.gsr-search-n')?.textContent === '1')
      const found = await names(page)
      assert.equal(found.at(-1), 'Фундаментная плита')
      assert.ok(found.length < 5, found.join(' | '))
      assert.ok(await page.locator('.gsr-seg[aria-label="Уровни заголовков"] button').first().isDisabled(), 'уровни — не при поиске')
      await page.fill('.gsr-search input', 'нет такой работы')
      await page.locator('.gsr-search-n', { hasText: 'нет' }).waitFor()
      assert.equal(await page.locator('.gsr-row').count(), 0)
      await page.fill('.gsr-search input', '')
      await page.waitForFunction((n) => document.querySelectorAll('.gsr-row').length === n, before.length)
      assert.deepEqual(await names(page), before)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('нет таблиц — «появится после обновления базы»; нет доступа — «Нет доступа к ГПР»; пустой — «не заполнен»', async () => {
    for (const [query, state, text] of [
      ['gsr=missing', 'missing', /ГПР появится после обновления базы/],
      ['gsr=denied', 'denied', /Нет доступа к ГПР/],
      ['gsr=empty&canEdit=0', 'empty', /ГПР не заполнен[\s\S]*ещё не загружен/],
    ]) {
      const { page, errors, close } = await open({ query, state })
      try {
        assert.match(await page.locator('.gsr-tab').innerText(), text, query)
        assert.equal(await page.locator('.gsr-tab button', { hasText: 'Загрузить из Excel' }).count(), 0, `${query}: без загрузки`)
        assert.deepEqual(errors, [], query)
      } finally {
        await close()
      }
    }
  })

  it('компьютер 1440: столбцы, уровни «1 2 Все» (запоминаются), «Позже срока: 3» — фильтр, «Откл.» +21; страница вбок не едет', async () => {
    const { page, errors, close } = await open()
    try {
      assert.deepEqual(await page.locator('.gsr-head .gsr-l > div').allTextContents(), ['Наименование', 'Начало', 'Окончание', 'Откл.'])
      assert.deepEqual(await names(page), ['Подготовительные работы', 'Подземная часть', 'Надземная часть', 'Инженерные системы', 'Ввод в эксплуатацию', 'Благоустройство'],
        'первый экран — уровень 1')
      assert.deepEqual(await page.locator('.gsr-seg[aria-label="Уровни заголовков"] button').allTextContents(), ['1', '2', 'Все'])
      await level(page, '2')
      await rowCount(page, 15)
      await level(page, 'Все')
      await rowCount(page, 17)
      await page.reload()
      await page.locator('.gsr-tab[data-gsr-state="ready"]').waitFor({ timeout: 120000 })
      await rowCount(page, 17)
      assert.match(await page.locator('.gsr-row[data-id="gi-g2-1-1"] .gsr-dev').innerText(), /\+21/)
      assert.equal(await page.locator('.gsr-row[data-id="gi-g2-1-1"] .gsr-b.is-late').count(), 1, 'хвост подрядчика позже срока')
      assert.equal(await page.locator('.gsr-row[data-id="gi-m1"] .gsr-b.is-ms').count(), 1, 'веха — ромб')
      assert.ok(await page.locator('.gsr-row[data-id="gi-g2-2"] .gsr-sh').count() > 0, 'сдвиг от исходного — значок у даты')
      // Стрелка у заголовка сильнее уровня.
      await page.locator('.gsr-row[data-id="gi-g3"] .gsr-tw').click()
      await rowCount(page, 14)
      const chip = page.locator('.gsr-chip.is-late')
      assert.match(await chip.innerText(), /Позже срока:\s*3/)
      await chip.click()
      await rowCount(page, 7)
      assert.deepEqual(await names(page), ['Подземная часть', 'Котлован', 'Шпунтовое ограждение', 'Надземная часть', 'Каркас, этажи 1–10', 'Инженерные системы', 'Электроснабжение и освещение'])
      await chip.click()
      const sizes = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }))
      assert.ok(sizes.doc <= sizes.win, `страница не шире окна: ${sizes.doc} > ${sizes.win}`)
      await shot(page, 'gsr-1440')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // shell=1&sidebar=1 — как в приложении: прокручивает .main-content (у .layout высота окна), а не окно.
  it('ГПР как у владельца (1680×830, 1366×768; без обвязки и в обвязке приложения): одна вертикальная прокрутка — у диаграммы; без подрядчиков нет «Откл.» и их легенды', async () => {
    for (const [query, viewport] of [['gsr=big', { width: 1680, height: 830 }], ['gsr=big', { width: 1366, height: 768 }],
      ['gsr=big&shell=1&sidebar=1', { width: 1680, height: 830 }], ['gsr=big&shell=1&sidebar=1', { width: 1366, height: 768 }]]) {
      const { page, errors, close } = await open({ query, viewport })
      try {
        await page.waitForFunction(() => document.querySelector('.gsr-scroll').style.maxHeight !== '')
        const m = await page.evaluate(() => {
          const s = document.querySelector('.gsr-scroll')
          const doc = document.documentElement
          const main = document.querySelector('.main-content')
          return {
            page: Math.max(doc.scrollHeight - doc.clientHeight, main ? main.scrollHeight - main.clientHeight : 0),
            inner: s.scrollHeight - s.clientHeight, bottom: s.getBoundingClientRect().bottom, win: innerHeight,
          }
        })
        assert.ok(m.page <= 1, `${query}: страница не прокручивается: ${JSON.stringify(m)}`)
        assert.ok(m.inner > 0 && m.bottom <= m.win, `диаграмма до низа окна и прокручивается сама: ${JSON.stringify(m)}`)
        assert.deepEqual(await page.locator('.gsr-head .gsr-l > div').allTextContents(), ['Наименование', 'Начало', 'Окончание'])
        const legend = await page.locator('.gsr-legend').innerText()
        assert.match(legend, /Срок заказчика[\s\S]*Общий срок раздела или группы[\s\S]*Веха[\s\S]*Цвет — раздел ГПР/)
        assert.doesNotMatch(legend, /Подрядчик|Сдвиг/)
        assert.equal(await page.locator('.gsr-chip').count(), 0, 'без подрядчиков — без плашки «Подрядчики не назначены»')
        // Соседние разделы — разного цвета; подпозиция — цвета своего раздела.
        const colors = await page.locator('.gsr-row .gsr-b.is-grp').evaluateAll((els) => els.slice(0, 3).map((e) => getComputedStyle(e, '::before').borderTopColor))
        assert.equal(new Set(colors).size, 3, colors.join(' | '))
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  // 15.12.2026, владелец: «слишком толстые и неоновые — тонкие линии, небольшое свечение, небольшие точки на концах».
  it('полосы — тонкие линии с точками на концах срока; у группы — кольца; подсказка ловится рядом с линией', async () => {
    const { page, errors, close } = await open({ query: 'gsr=sample' })
    try {
      await level(page, 'Все')
      const look = (sel) => page.locator(sel).evaluateAll((els) => els.map((e) => {
        const cs = getComputedStyle(e)
        const pseudo = (p) => { const s = getComputedStyle(e, p); return s.content === 'none' ? null : { w: s.width, ring: s.borderTopWidth, fill: s.backgroundColor } }
        return { cls: [...e.classList].filter((c) => /^(is-|dot-)/.test(c)).join(' '), size: cs.backgroundSize, shadow: cs.boxShadow, s: pseudo('::before'), e: pseudo('::after') }
      }))
      // Позиция: линия 2px без тени у блока, точки 6px на обоих концах.
      const [cust] = await look('.gsr-row[data-id="gi-g2-1-1"] .gsr-b.is-cust')
      assert.match(cust.size, /^100% 2px,/, JSON.stringify(cust))
      assert.equal(cust.shadow, 'none')
      assert.deepEqual([cust.s?.w, cust.e?.w], ['6px', '6px'], JSON.stringify(cust))
      // Подрядчик позже срока: точка в начале «в срок» и в конце красного хвоста, на стыке — нет.
      const ctr = await look('.gsr-row[data-id="gi-g2-1-1"] .gsr-b:is(.is-ctr, .is-late)')
      assert.deepEqual(ctr.map((b) => b.cls), ['is-ctr dot-s', 'is-late dot-e'])
      assert.ok(ctr[0].s && !ctr[0].e && !ctr[1].s && ctr[1].e, JSON.stringify(ctr))
      // Сдвиг от исходного: точки только у концов текущего срока, исходный кусок — без точек.
      const shifted = await look('.gsr-row[data-id="gi-g2-2"] .gsr-b:is(.is-cust, .is-add, .is-cut)')
      assert.ok(shifted.length >= 2, JSON.stringify(shifted))
      assert.equal(shifted.filter((b) => b.s).length, 1, JSON.stringify(shifted))
      assert.equal(shifted.filter((b) => b.e).length, 1, JSON.stringify(shifted))
      // Группа: кольца (обводка 2px без заливки), линия — между кольцами.
      const [grp] = await look('.gsr-row[data-id="gi-g2"] .gsr-b.is-grp')
      assert.deepEqual([grp.s?.ring, grp.s?.fill, grp.e?.ring], ['2px', 'rgba(0, 0, 0, 0)', '2px'], JSON.stringify(grp))
      assert.match(grp.size, /^calc\(100% - 8px\) 2px,/, JSON.stringify(grp))
      // Зона наведения — шире линии: подсказка открывается и в 4px от неё.
      const bb = await page.locator('.gsr-row[data-id="gi-g2-1-1"] .gsr-b.is-cust').boundingBox()
      await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2 + 4)
      await page.locator('.gsr-tip').waitFor()
      assert.match(await page.locator('.gsr-tip').innerText(), /Шпунтовое ограждение/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // «Весь срок» на 1366: неделя — около 10 px; короче двух точек — капсула без точек, а не «гантель».
    const big = await open({ query: 'gsr=big', viewport: { width: 1366, height: 768 } })
    try {
      await level(big.page, 'Все')
      const bars = await big.page.locator('.gsr-b.gsr-ln.is-cust.dot-s.dot-e').evaluateAll((els) => els.map((e) => ({
        w: e.getBoundingClientRect().width, short: e.classList.contains('is-short'), after: getComputedStyle(e, '::after').content,
        pill: getComputedStyle(e, '::before').width,
      })))
      const short = bars.filter((b) => b.short)
      assert.ok(short.length > 0, `есть короткие: ${bars.map((b) => b.w.toFixed(1)).slice(0, 20)}`)
      for (const b of bars) assert.equal(b.short, b.w < 14, JSON.stringify(b))
      for (const b of short) assert.ok(b.after === 'none' && parseFloat(b.pill) >= 6, JSON.stringify(b))
      assert.deepEqual(big.errors, [])
    } finally {
      await big.close()
    }
  })

  it('шкалу «Месяцы» тянут мышью в обе стороны; после перетаскивания окно не открывается, щелчок — открывает', async () => {
    const { page, errors, close } = await open({ query: 'gsr=big' })
    try {
      await page.locator('.gsr-seg[aria-label="Масштаб"] button[aria-label="Месяцы"]').click()
      await level(page, 'Все')
      const pos = () => page.evaluate(() => { const s = document.querySelector('.gsr-scroll'); return [s.scrollLeft, s.scrollTop] })
      const [x0, y0] = await pos()
      const b = await page.locator('.gsr-scroll').boundingBox()
      const at = { x: b.x + b.width - 200, y: b.y + 300 }
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      await page.mouse.move(at.x - 150, at.y - 120, { steps: 8 })
      await page.mouse.up()
      const [x1, y1] = await pos()
      assert.ok(x1 - x0 >= 140 && y1 - y0 >= 110, `сдвинулось: ${x0},${y0} → ${x1},${y1}`)
      await page.waitForTimeout(200)
      assert.equal(await dialog(page).count(), 0, 'перетаскивание — не щелчок')
      await page.mouse.click(at.x - 150, at.y)
      await dialog(page).waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('окно позиции без сдвига от исходного: мини-диаграмма без лишнего «0» (подписи не съезжают)', async () => {
    for (const query of ['gsr=sample', 'gsr=sample&canEdit=0']) {
      const { page, errors, close } = await open({ query })
      try {
        await level(page, 'Все')
        await page.locator('.gsr-row[data-id="gi-g2-1-2"] .gsr-nm').click()
        await dialog(page).locator('.gsr-mini').waitFor()
        const labels = await dialog(page).locator('.gsr-mini .gsr-k').allTextContents()
        assert.deepEqual(labels, ['Заказчик', 'ООО «Бета-Шпунт»', 'ИП Земляные работы'], query)
        assert.doesNotMatch(await dialog(page).locator('.gsr-mini').innerText(), /^0$/m, query)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('телефон 390: «Позиция / Откл.», даты строкой, «Месяцы»; окно позиции во весь экран; страница вбок не едет', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 844 } })
    try {
      assert.deepEqual(await page.locator('.gsr-head .gsr-l > div').allTextContents(), ['Позиция', 'Откл.'])
      assert.equal(await page.locator('.gsr-seg[aria-label="Масштаб"] button[aria-pressed="true"]').getAttribute('aria-label'), 'Месяцы')
      await level(page, 'Все')
      await rowCount(page, 17)
      assert.match(await page.locator('.gsr-row[data-id="gi-g1-1"] .gsr-sub').innerText(), /01\.09\.2026 — 27\.11\.2026/)
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'страница не шире телефона')
      // Диаграмма не выше окна: докрутили до неё — дальше прокручивается она, шкала месяцев закреплена.
      const v = await page.evaluate(() => ({ h: document.querySelector('.gsr-scroll').getBoundingClientRect().height, win: innerHeight,
        head: getComputedStyle(document.querySelector('.gsr-head')).position }))
      assert.ok(v.h <= v.win && v.head === 'sticky', JSON.stringify(v))
      await page.locator('.gsr-row[data-id="gi-g2-2"] .gsr-nm').click()
      await dialog(page).waitFor()
      const fits = await page.evaluate(() => {
        const m = document.querySelector('.gsr-modal')
        return { w: Math.round(m.getBoundingClientRect().width), doc: document.documentElement.scrollWidth }
      })
      assert.ok(fits.w >= 388 && fits.doc <= 390, JSON.stringify(fits))
      await shot(page, 'gsr-390-dialog')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('только просмотр: ни «Позиция», ни «Выбрать», в окне — без полей и «Сохранить»; подрядчик с тендером ссылкой, подпись', async () => {
    const { page, errors, close } = await open({ query: 'gsr=sample&canEdit=0' })
    try {
      assert.equal(await page.locator('.gsr-bar button[aria-label="Позиция"]').count(), 0)
      assert.equal(await page.locator('.gsr-bar button[aria-label="Выбрать"]').count(), 0)
      await level(page, 'Все')
      await page.locator('.gsr-row[data-id="gi-g2-2"] .gsr-nm').click()
      const dlg = dialog(page)
      await dlg.waitFor()
      assert.equal(await dlg.locator('input, textarea').count(), 0)
      assert.equal(await dlg.locator('button', { hasText: 'Сохранить' }).count(), 0)
      const text = await dlg.innerText()
      assert.match(text, /Фундаментная плита/)
      assert.match(text, /сдвинуто на \+21/)
      assert.match(text, /Окончание сдвинуто на \+21 дн\. дополнительным соглашением\./)
      assert.equal(await dlg.locator('a.gsr-tender[href="/tenders/gt-9403"]').count(), 1, 'тендер — ссылкой на карточку')
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached' })
      await page.locator('.gsr-row[data-id="gi-g4-2"] .gsr-nm').click()
      await dialog(page).waitFor()
      assert.match(await dialog(page).innerText(), /Тендер № 9399/, 'удалённый тендер — номером')
      assert.equal(await dialog(page).locator('a.gsr-tender').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('база без 20270321 (выкладка раньше миграции): ГПР открывается без «№ п/п» и «Вид работ», правка администратора пишется', async () => {
    const { page, errors, close } = await open({ query: 'gsr=sample&gsrNoPos=1' })
    try {
      assert.ok(await page.locator('.gsr-row').count() > 0)
      assert.equal(await page.locator('.gsr-row .gsr-nm .gsr-code').count(), 0, 'номеров нет — колонки нет')
      const missing = await page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'object_gsr_items' && r.missing).map((r) => r.missing))
      assert.deepEqual(missing, ['pos_no'], 'полный набор спрошен один раз, дальше — прежний')
      await level(page, 'Все')
      await page.locator('.gsr-row[data-id="gi-g2-2"] .gsr-nm').click()
      const dlg = dialog(page)
      await dlg.waitFor()
      assert.equal(await dlg.locator('input[aria-label="№ п/п"], input[aria-label="Вид работ"]').count(), 0, 'полей, которые некуда записать, нет')
      assert.equal(await dlg.locator('input[aria-label="Шифр"]').count(), 1)
      await dlg.locator('input[aria-label="Окончание заказчика"]').fill('2027-05-14')
      await dlg.locator('button', { hasText: 'Сохранить' }).click()
      await page.locator('.gsr-toast', { hasText: 'Сохранено' }).waitFor()
      await dlg.waitFor({ state: 'detached' })
      assert.deepEqual(await page.evaluate(() => Object.keys(window.__gsrDb().log.at(-1).changes)), ['customer_end'])
      assert.equal(await page.locator('.gsr-tab').getAttribute('data-gsr-state'), 'ready')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('администратор: даты черновиком, «Сохранить» пишет только изменённое; запись — в истории позиции и ГПР', async () => {
    const { page, errors, close } = await open()
    try {
      await level(page, 'Все')
      await page.locator('.gsr-row[data-id="gi-g2-2"] .gsr-nm').click()
      const dlg = dialog(page)
      await dlg.waitFor()
      const before = await page.evaluate(() => window.__gsrDb().log.length)
      await dlg.locator('input[aria-label="Окончание заказчика"]').fill('2027-05-14')
      assert.equal(await page.evaluate(() => window.__gsrDb().log.length), before, 'до «Сохранить» в базу ничего не ушло')
      await dlg.locator('button', { hasText: 'Сохранить' }).click()
      await page.locator('.gsr-toast', { hasText: 'Сохранено' }).waitFor()
      await dlg.waitFor({ state: 'detached' })
      const last = await page.evaluate(() => window.__gsrDb().log.at(-1))
      assert.equal(last.entity, 'item')
      assert.deepEqual(Object.keys(last.changes), ['customer_end'], 'только изменённое поле')
      assert.deepEqual(last.changes.customer_end, { old: '2027-04-30', new: '2027-05-14' })
      await page.locator('.gsr-bar button[aria-label="История ГПР"]').click()
      const hist = dialog(page)
      await hist.locator('.gsr-hist li').first().waitFor()
      assert.match(await hist.locator('.gsr-hist li').first().innerText(), /Окончание заказчика: 30\.04\.2027 → 14\.05\.2027/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('администратор: «Выбрать» → «Сгруппировать» — новая группа на месте первой, позиции в ней по порядку', async () => {
    const { page, errors, close } = await open()
    try {
      await level(page, 'Все')
      await page.locator('.gsr-bar button[aria-label="Выбрать"]').click()
      await page.locator('.gsr-row[data-id="gi-g1-1"] .gsr-check').check()
      await page.locator('.gsr-row[data-id="gi-g1-2"] .gsr-check').check()
      await page.locator('.gsr-sel-bar button', { hasText: 'Сгруппировать' }).click()
      const dlg = dialog(page)
      await dlg.locator('input').fill('Дороги и ограждение')
      await dlg.locator('button[type="submit"]').click()
      await page.locator('.gsr-toast', { hasText: 'Группа создана' }).waitFor()
      const items = await page.evaluate(() => window.__gsrDb().items)
      const group = items.find((i) => i.name === 'Дороги и ограждение')
      assert.equal(group.parent_id, 'gi-g1')
      assert.deepEqual(items.filter((i) => i.parent_id === group.id).sort((a, b) => a.sort_order - b.sort_order).map((i) => i.id), ['gi-g1-1', 'gi-g1-2'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('пустой ГПР: загрузка из Excel — предпросмотр (группы по шифру, веха), ошибка запрещает загрузку, одна запись истории', async () => {
    const { page, errors, close } = await open({ query: 'gsr=empty', state: 'empty' })
    try {
      await page.locator('.gsr-tab button', { hasText: 'Загрузить из Excel' }).click()
      const dlg = dialog(page)
      await dlg.waitFor()
      // Окончание раньше начала — загрузка недоступна.
      await dlg.locator('input[type="file"]').setInputFiles(gsrWorkbook([['1', 'Подготовка', serial('2027-03-31'), serial('2027-01-11')]]))
      await dlg.locator('.gsr-imp-list.is-error').waitFor()
      assert.ok(await dlg.locator('.gsr-dlg-f button.is-primary').isDisabled())
      await dlg.locator('input[type="file"]').setInputFiles(gsrWorkbook([
        ['1', 'Подготовка', serial('2027-01-11'), serial('2027-03-31')],
        ['1.1', 'Ограждение', serial('2027-01-11'), serial('2027-02-15')],
        ['1.2', 'Дороги', serial('2027-02-01'), serial('2027-03-31')],
        ['2', 'Сдача объекта', '', '20.12.2027'],
      ]))
      await dlg.locator('.gsr-imp-stats').waitFor()
      assert.match(await dlg.locator('.gsr-imp-stats').innerText(), /Позиций:\s*4[\s\S]*групп:\s*1[\s\S]*вех:\s*1/)
      const go = dlg.locator('.gsr-dlg-f button.is-primary')
      assert.match(await go.innerText(), /Загрузить 4 позиции/)
      await go.click()
      await page.locator('.gsr-toast', { hasText: 'Загружено 4 позиции' }).waitFor()
      await page.locator('.gsr-tab[data-gsr-state="ready"]').waitFor()
      const db = await page.evaluate(() => window.__gsrDb())
      assert.equal(db.items.length, 4)
      assert.equal(db.items.find((i) => i.code === '1.1').parent_id, db.items.find((i) => i.code === '1').id)
      assert.deepEqual(db.items.find((i) => i.code === '2'), { ...db.items.find((i) => i.code === '2'), customer_start: null, customer_end: '2027-12-20', baseline_end: '2027-12-20' })
      assert.deepEqual(db.log.map((e) => e.entity), ['import'], 'одна запись истории')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})
