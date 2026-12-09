// ГСР объекта (вкладка «ГСР» карточки объекта, миграция 20270315): утилиты src/utils/objectGsr.js — даты, дерево позиций,
// полоса группы по детям (свои даты группы — сильнее), «позже срока» и столбец «Откл.» (позиция и худшее по группе),
// веха, сдвиг сроков заказчика от исходного графика и участки полосы (общее / добавлено / убрано), линия подрядчика с
// красным хвостом, шкала «Весь срок» / «Месяцы», сворачивание по уровням «1 2 3 Все» и стрелкой, история «было / стало»,
// разбор загрузки из Excel (группа — по шифру-предку через «.» и «-», повтор шифра, нет предка, без дат, веха,
// нераспознанная дата, окончание раньше начала), порядок ↑/↓, «Сгруппировать» / «Разгруппировать»; файлы миграций и
// шлюза. Данные вымышленные. База — object-gsr-db.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  dayOf, isoOf, fmtDay, plural, signedDays, buildGsrTree, contractorDeviation, nodePath, gsrSummary, customerSegments,
  contractorSegments, gsrRange, gsrScale, isGroupOpen, visibleGsrRows, headerLevels, describeGsrLog, parseCellDate,
  guessGsrColumns, codeAncestors, parseGsrRows, importPayload, moveWithinSiblings, nextSortOrder, groupPlan, ungroupPlan,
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

  it('сводка: срок по позициям, позже срока, разных подрядчиков', () => {
    const s = gsrSummary(buildGsrTree(ITEMS, CTRS))
    assert.deepEqual([fmtDay(s.start), fmtDay(s.end), s.lateN, s.contractorsN, s.itemsN], ['01.02.2027', '10.06.2027', 2, 3, 5])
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
      { title: 'Загрузка ГСР из Excel', subject: '', lines: ['Позиций: 236, из них групп: 21', 'Файл: «ГСР.xlsx»'] })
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
    assert.deepEqual(guessGsrColumns(rows), { headerRow: 2, code: 0, name: 2, start: 3, end: 4 })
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
    assert.deepEqual(Object.keys(importPayload(res.items)[0]), ['key', 'parent_key', 'code', 'name', 'start', 'end'])
    const bad = parseGsrRows([['Наименование', 'Начало', 'Окончание'], ['Стены', '10.02.2027', '01.02.2027'], ['', '01.01.2027', '']],
      guessGsrColumns([['Наименование', 'Начало', 'Окончание']]))
    assert.deepEqual(bad.errors, ['Строка 2: окончание раньше начала', 'Строка 3: есть сроки, нет наименования'])
    assert.deepEqual(parseGsrRows([], null).errors, ['Не найден столбец «Наименование»'])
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
