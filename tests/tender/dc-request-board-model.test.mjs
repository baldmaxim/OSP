// Доска «Заявок на ДС»: наборы колонок, порядок карточек, место при переносе, права, условия записи, счётчик правок и предел
// ожидания (src/pages/dc-requests-board/model). Без браузера; страница — в dc-request-board.test.mjs.
import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  BOARD_SETS, CLOSED_PAGE, COLUMN_SORTS, KEYS, ORDER_LIMIT, SET_KEYS, asDue, availableSetKeys, canMoveIn, canPlaceIn, columnOf,
  dueStateOf, firstHidden, hasOrderColumns, nextSort, orderOf, placeFor, readStored, shownPlace, sortKey, sortOf, wherePrevious,
  writeStored,
} from '../../src/pages/dc-requests-board/model/board.js'
import { createEditTracker, writeWithin } from '../../src/pages/dc-requests-board/model/writes.js'

const set = BOARD_SETS.stage
// Заявка, созданная в t секунд от начала отсчёта; place — место в наборе этапов (null — по времени создания).
const BASE = Date.parse('2026-12-01T00:00:00Z') / 1000
const card = (id, t, place = null, over = {}) => ({
  id, created_at: new Date((BASE + t) * 1000).toISOString(), status: 'in_work', board_order_stage: place, ...over,
})
const manual = rows => [...rows].sort(COLUMN_SORTS.manual.compare(set)).map(r => r.id)

describe('Наборы колонок и порядок', () => {
  it('три набора, свои колонки; статус без значения — в колонке по умолчанию', () => {
    assert.deepEqual(SET_KEYS, ['stage', 'sto', 'oks'])
    assert.deepEqual(BOARD_SETS.stage.columns.map(c => c.value), ['contract_check', 'check_result', 'in_work', 'completed'])
    assert.deepEqual(BOARD_SETS.sto.columns.map(c => c.value), ['not_started', 'in_progress', 'completed', 'not_required'])
    assert.deepEqual(BOARD_SETS.oks.columns.map(c => c.value), ['not_checked', 'incomplete', 'accepted', 'submitted', 'not_submitted'])
    assert.equal(BOARD_SETS.stage.valueOf({ status: null }), 'in_work')
    assert.equal(BOARD_SETS.sto.valueOf({}), 'not_started')
    assert.equal(BOARD_SETS.oks.valueOf({}), 'not_checked')
    assert.equal(columnOf(BOARD_SETS.oks, { submission_check: 'submitted' }).label, 'Подано заказчику')
    for (const key of SET_KEYS) assert.ok(BOARD_SETS[key].columns.every(c => c.color && c.label && c.short), key)
  })

  it('набора СТО и ОКС нет без их колонок', () => {
    assert.deepEqual(availableSetKeys({ sto: true, oks: true }), ['stage', 'sto', 'oks'])
    assert.deepEqual(availableSetKeys({ sto: false, oks: true }), ['stage', 'oks'])
    assert.deepEqual(availableSetKeys({ sto: false, oks: false }), ['stage'])
  })

  it('свой порядок: место, без него — время создания; выше — больше', () => {
    const rows = [card('old', 0), card('new', 100), card('placed', 50, BASE + 500), card('low', 200, BASE - 5)]
    assert.equal(orderOf(set, rows[0]), BASE)
    assert.equal(orderOf(set, rows[2]), BASE + 500)
    assert.deepEqual(manual(rows), ['placed', 'new', 'old', 'low'])
    // Свой порядок каждого набора — отдельный.
    assert.equal(orderOf(BOARD_SETS.sto, rows[2]), BASE + 50)
  })

  it('по дате и сроку; кнопка порядка ходит по кругу, незнакомое — свой порядок', () => {
    const rows = [
      card('a', 0, null, { expected_approval_date: '2027-01-10' }), card('b', 100),
      card('c', 50, null, { expected_approval_date: '2027-01-05' }),
    ]
    const by = mode => [...rows].sort(COLUMN_SORTS[mode].compare(set)).map(r => r.id)
    assert.deepEqual(by('newest'), ['b', 'c', 'a'])
    assert.deepEqual(by('oldest'), ['a', 'c', 'b'])
    assert.deepEqual(by('due'), ['c', 'a', 'b'])
    assert.equal(sortOf({ 'stage:in_work': 'due' }, sortKey(set, 'in_work')), 'due')
    assert.equal(sortOf({ 'stage:in_work': 'мусор' }, sortKey(set, 'in_work')), 'manual')
    assert.equal(sortOf(null, 'stage:in_work'), 'manual')
    assert.deepEqual(['manual', 'newest', 'oldest', 'due'].map(nextSort), ['newest', 'oldest', 'due', 'manual'])
  })

  it('срок: у завершённой не подсвечивается', () => {
    const late = { expected_approval_date: '2020-01-01', status: 'in_work' }
    assert.equal(dueStateOf(late), 'overdue')
    assert.equal(dueStateOf({ ...late, status: 'completed' }), 'closed')
    assert.equal(dueStateOf({ status: 'in_work' }), 'none')
    assert.deepEqual(asDue(late), { due_date: '2020-01-01', status: 'in_progress' })
  })
})

describe('Место карточки при переносе', () => {
  const rows = [card('a', 300), card('b', 200), card('c', 100)]
  const moved = card('x', 0, null, { status: 'check_result' })

  it('перед первой, между соседями, в конец', () => {
    assert.deepEqual(placeFor(set, rows, 'a', moved), { value: BASE + 301, shifts: [] })
    assert.deepEqual(placeFor(set, rows, 'b', moved), { value: BASE + 250, shifts: [] })
    assert.deepEqual(placeFor(set, rows, null, moved), { value: BASE + 99, shifts: [] })
  })

  it('пустая колонка — места нет: его ставит база', () => {
    assert.deepEqual(placeFor(set, [], null, moved), { value: null, shifts: [] })
    assert.deepEqual(placeFor(set, [], 'a', moved), { value: null, shifts: [] })
  })

  it('соседки в колонке уже нет — места нет, а не «в конец»', () => {
    assert.deepEqual(placeFor(set, rows, 'нет-такой', moved), { value: null, shifts: [] })
  })

  it('прежнее место карточки не присылается: другая точка промежутка', () => {
    assert.equal(placeFor(set, rows, 'a', { ...moved, board_order_stage: BASE + 301 }).value, BASE + 302)
    assert.equal(placeFor(set, rows, null, { ...moved, board_order_stage: BASE + 99 }).value, BASE + 98)
    const between = placeFor(set, rows, 'b', { ...moved, board_order_stage: BASE + 250 }).value
    assert.ok(between > BASE + 200 && between < BASE + 300 && between !== BASE + 250, String(between))
  })

  it('верхняя карточка у границы — место остаётся внутри ограничения', () => {
    const top = [card('a', 0, ORDER_LIMIT - 1), card('b', 100)]
    const { value, shifts } = placeFor(set, top, 'a', moved)
    assert.ok(value > ORDER_LIMIT - 1 && value < ORDER_LIMIT, String(value))
    assert.deepEqual(shifts, [])
  })

  // Бросить 60 карточек подряд в один промежуток: порядок всегда как бросили, а при раздвижке соседи не меняются местами ни после
  // одной записи.
  const squeeze = (beforeOf, expected) => {
    let column = [card('A', 1001), card('B', 1000)]
    let shifted = 0
    for (let i = 1; i <= 60; i += 1) {
      const next = card(`n${i}`, i, null, { status: 'check_result' })
      const { value, shifts } = placeFor(set, column, beforeOf(i), next)
      assert.ok(Number.isFinite(value), `бросок ${i}: места нет`)
      const order = manual(column)
      shifted += shifts.length
      for (const shift of shifts) {
        column = column.map(r => (r.id === shift.id ? { ...r, board_order_stage: shift.value } : r))
        assert.deepEqual(manual(column), order, `бросок ${i}: соседи после раздвижки ${shift.id}`)
      }
      column = [...column, { ...next, status: 'in_work', board_order_stage: value }]
      assert.deepEqual(manual(column), expected(i), `бросок ${i}`)
      const places = column.map(r => orderOf(set, r))
      assert.equal(new Set(places).size, places.length, `бросок ${i}: места различаются`)
    }
    return shifted
  }
  const upTo = i => Array.from({ length: i }, (_, k) => `n${k + 1}`)

  it('60 бросков над нижней карточкой', () => {
    assert.ok(squeeze(() => 'B', i => ['A', ...upTo(i), 'B']) > 0, 'раздвижка должна понадобиться')
  })

  it('60 бросков под верхнюю карточку', () => {
    assert.ok(squeeze(i => (i === 1 ? 'B' : `n${i - 1}`), i => ['A', ...upTo(i).reverse(), 'B']) > 0)
  })

  it('соседи с одним местом раздвигаются, верхние — сверху вниз', () => {
    const tied = [card('a', 3, BASE + 10), card('b', 2, BASE + 10), card('c', 1, BASE + 10)]
    const { value, shifts } = placeFor(set, tied, 'c', moved)
    assert.deepEqual(shifts.map(s => s.id), ['a', 'b'])
    assert.ok(shifts[0].value > shifts[1].value && shifts[1].value > value && value > BASE + 10)
  })

  it('число для показа: куда бросили, без места — наверх', () => {
    assert.equal(shownPlace(set, rows, 'b'), BASE + 250)
    assert.equal(shownPlace(set, rows, null), BASE + 99)
    assert.ok(shownPlace(set, rows, undefined) > ORDER_LIMIT)
  })

  it('первая непоказанная: несомая из числа показанных место не занимает', () => {
    const list = Array.from({ length: 25 }, (_, i) => ({ id: `r${i + 1}` }))
    assert.equal(firstHidden(list, 'другая', CLOSED_PAGE), 'r21')
    assert.equal(firstHidden(list, 'r1', CLOSED_PAGE), 'r21')
    assert.equal(firstHidden(list, 'r22', CLOSED_PAGE), 'r21')
    assert.equal(firstHidden(list.slice(0, 20), 'r1', CLOSED_PAGE), null)
  })
})

describe('Права и условия записи', () => {
  const who = (over) => ({ canEdit: false, isSto: false, isCost: false, ordered: true, ...over })

  it('кто меняет статус и кто расставляет карточки', () => {
    const rights = over => SET_KEYS.map(key => [canMoveIn(key, who(over)), canPlaceIn(key, who(over))])
    assert.deepEqual(rights({ canEdit: true }), [[true, true], [true, true], [false, false]])
    assert.deepEqual(rights({ isSto: true }), [[false, false], [true, false], [false, false]])
    assert.deepEqual(rights({ isCost: true }), [[false, false], [false, false], [true, false]])
    assert.deepEqual(rights({ isCost: true, canEdit: true }), [[true, true], [true, true], [true, true]])
    assert.deepEqual(rights({ canEdit: true, ordered: false }), [[true, false], [true, false], [false, false]])
    assert.deepEqual(rights({}), [[false, false], [false, false], [false, false]])
  })

  it('колонки места в базе — по строкам', () => {
    assert.equal(hasOrderColumns([{ board_order_stage: null }]), true)
    assert.equal(hasOrderColumns([{ id: 'a' }]), false)
    assert.equal(hasOrderColumns([]), false)
  })

  it('пустое прежнее значение — is null, остальное — eq', () => {
    const calls = []
    const query = { eq: (...a) => { calls.push(['eq', ...a]); return query }, is: (...a) => { calls.push(['is', ...a]); return query } }
    assert.equal(wherePrevious(query, { status: 'in_work', checked_at: null, deleted_at: undefined }), query)
    assert.deepEqual(calls, [['eq', 'status', 'in_work'], ['is', 'checked_at', null], ['is', 'deleted_at', null]])
  })
})

describe('Выбор в браузере', () => {
  const original = globalThis.localStorage
  afterEach(() => { globalThis.localStorage = original })
  const storage = (init = {}) => {
    const data = new Map(Object.entries(init))
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) }
  }

  it('записанное читается; испорченное и недоступное — значение по умолчанию', () => {
    globalThis.localStorage = storage({ [KEYS.view]: '{не json' })
    assert.equal(readStored(KEYS.view, 'board'), 'board')
    assert.equal(readStored(KEYS.set, 'stage'), 'stage')
    writeStored(KEYS.view, 'list')
    assert.equal(readStored(KEYS.view, 'board'), 'list')
    globalThis.localStorage = { getItem() { throw new Error('SecurityError') }, setItem() { throw new Error('QuotaExceededError') } }
    assert.equal(readStored(KEYS.hide, false), false)
    assert.doesNotThrow(() => writeStored(KEYS.hide, true))
  })
})

describe('Счётчик правок и предел ожидания', () => {
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }

  it('правка меняет счётчик в начале и в конце; idle() ждёт незаконченные', async () => {
    const edits = createEditTracker()
    await edits.idle()
    const write = deferred()
    const before = edits.epoch()
    const done = edits.run(() => write.promise)
    assert.equal(edits.active(), 1)
    const started = edits.epoch()
    assert.ok(started > before)
    let idle = false
    const waiting = edits.idle().then(() => { idle = true })
    await new Promise(r => setTimeout(r, 10))
    assert.equal(idle, false)
    write.resolve('ok')
    assert.equal(await done, 'ok')
    await waiting
    assert.ok(edits.epoch() > started)
    assert.equal(edits.active(), 0)
  })

  it('зависшая правка держит чтение не дольше предела, её конец всё равно меняет счётчик', async () => {
    const edits = createEditTracker(20)
    const write = deferred()
    const done = edits.run(() => write.promise)
    await edits.idle()
    assert.equal(edits.active(), 0)
    const epoch = edits.epoch()
    write.resolve()
    await done
    assert.ok(edits.epoch() > epoch)
    assert.equal(edits.active(), 0)
  })

  it('сбой записи не оставляет её незаконченной', async () => {
    const edits = createEditTracker()
    await assert.rejects(edits.run(() => Promise.reject(new Error('нет'))), /нет/)
    assert.equal(edits.active(), 0)
  })

  it('молчащий сервер: запрос прерван, ошибка с timeout, поздний ответ не применяется', async () => {
    const answer = deferred()
    let signal = null
    const query = { abortSignal: (s) => { signal = s; return answer.promise } }
    await assert.rejects(writeWithin(query, 20), e => e.timeout === true && e.message === 'Сервер не ответил')
    assert.equal(signal.aborted, true)
    answer.resolve({ data: [{ id: 'поздно' }] })
    assert.deepEqual(await writeWithin({ abortSignal: () => Promise.resolve({ data: [] }) }, 1000), { data: [] })
  })
})
