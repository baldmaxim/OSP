// Реестр кабинета подрядчика, вкладки «Открытые» и «Завершённые» (волна 18.12.2026, решение владельца В6): какие строки функции кабинета
// на какую вкладку попадают — чистые правила src/utils/cabinetTenderList.js, без браузера. Вид вкладок, итог в строке, прямая ссылка и
// просмотр от имени учётки — tests/tender/contractor-cabinet.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  HISTORY_STATUSES, isCurrentTender, isDeclined, isOpenListTender, isHistoryTender, splitCabinetTenders, resultRank, RESULT_CONCURRENCY,
  reconcileResultQueue, resultScope,
} from '../../src/utils/cabinetTenderList.js'

// Строка кабинета в виде страницы (fromCabinetRow): статус тендера, признак приёма, доступ организации, отметка участия.
const row = (id, status, extra = {}) => ({
  id, public_tender_number: Number(id.replace(/\D/g, '')) || null, status, isOpen: status === 'Идет тендерная процедура',
  access: 'invited', participationStatus: 'proposal_provided', ...extra,
})
const ids = (rows) => rows.map((t) => t.id)

describe('Реестр кабинета подрядчика: вкладки «Открытые» и «Завершённые»', () => {
  it('«Открытые»: идёт приём КП и организация не отказалась; без доступа (просто открытый тендер) — тоже открытый', () => {
    const { open, done } = splitCabinetTenders([
      row('t1', 'Идет тендерная процедура'),
      row('t2', 'Идет тендерная процедура', { access: null, participationStatus: null }),
      row('t3', 'Идет тендерная процедура', { participationStatus: 'declined' }),
      row('t4', 'Идет тендерная процедура', { access: 'pending', participationStatus: null }),
    ])
    assert.deepEqual(ids(open), ['t1', 't2', 't4'], 'отказавшегося в открытых нет')
    assert.deepEqual(ids(done), [])
  })

  it('«Завершённые»: «Подведение итогов», «Завершен», «Перезапуск» и доступ организации — участник или заявка, в том числе отказавшаяся и отклонённая', () => {
    const { open, done } = splitCabinetTenders([
      row('t10', 'Подведение итогов'),
      row('t11', 'Завершен'),
      row('t12', 'Перезапуск'),
      row('t13', 'Завершен', { participationStatus: 'declined' }),
      row('t14', 'Завершен', { access: 'rejected', participationStatus: null }),
      row('t15', 'Завершен', { access: 'pending', participationStatus: null }),
      row('t16', 'Подведение итогов', { access: 'accepted', participationStatus: null }),
    ])
    assert.deepEqual(ids(open), [])
    assert.deepEqual(ids(done), ['t10', 't11', 't12', 't13', 't14', 't15', 't16'])
    assert.deepEqual(HISTORY_STATUSES, ['Подведение итогов', 'Завершен', 'Перезапуск'])
  })

  it('«Приостановка тендера», «Подготовка ВОР» и прочие статусы — нигде, даже при доступе организации; без доступа завершённого тоже нет', () => {
    const { open, done, shown } = splitCabinetTenders([
      row('t20', 'Приостановка тендера'),
      row('t21', 'Подготовка ВОР'),
      row('t22', 'Заявка на тендер'),
      row('t23', 'Завершен', { access: null, participationStatus: null }),
      row('t24', 'Завершен'),
    ])
    assert.deepEqual(ids(open), [])
    assert.deepEqual(ids(done), ['t24'])
    assert.deepEqual(ids(shown), ['t24'], 'по прямой ссылке открываются только показываемые строки')
  })

  it('учётка с регистрации на сайте: вкладки «Завершённые» нет, даже если сервер вдруг прислал прошлые тендеры', () => {
    const rows = [row('t30', 'Идет тендерная процедура'), row('t31', 'Завершен'), row('t32', 'Подведение итогов')]
    const own = splitCabinetTenders(rows, { selfRegistered: true })
    assert.deepEqual(ids(own.open), ['t30'])
    assert.deepEqual(ids(own.done), [])
    assert.deepEqual(ids(own.shown), ['t30'], 'завершённый не открывается и по прямой ссылке')
    assert.deepEqual(ids(splitCabinetTenders(rows).done), ['t31', 't32'], 'у обычной учётки они есть')
  })

  it('идёт ли приём — по признаку функции кабинета; без него (прежняя база) — по статусу; признак сильнее статуса', () => {
    assert.equal(isCurrentTender({ isOpen: true, status: 'Завершен' }), true)
    assert.equal(isCurrentTender({ isOpen: false, status: 'Идет тендерная процедура' }), false)
    assert.equal(isCurrentTender({ status: 'Идет тендерная процедура' }), true)
    assert.equal(isCurrentTender({ status: 'Завершен' }), false)
    // Приём закрыт, а статус «Идет…» (тендер не основной или объект не стройки): ни открытый, ни завершённый.
    const odd = row('t40', 'Идет тендерная процедура', { isOpen: false })
    assert.equal(isOpenListTender(odd), false)
    assert.equal(isHistoryTender(odd), false)
    assert.equal(isDeclined({ participationStatus: 'declined' }), true)
    assert.equal(isDeclined({ participationStatus: 'proposal_provided' }), false)
  })

  it('порядок итогов в «Ваше участие»: победил, второе место, итоги подводятся, перезапуск, прочее; пока итог читается — в конце; null — как «завершён»', () => {
    const order = [{ kind: 'win' }, { kind: 'second' }, { kind: 'summing' }, { kind: 'restart' }, { kind: 'closed' }, null, undefined].map(resultRank)
    assert.deepEqual(order, [0, 1, 2, 3, 4, 4, 5])
    assert.ok(RESULT_CONCURRENCY >= 1 && RESULT_CONCURRENCY <= 6, 'итоги читаются не толпой')
  })

  it('очередь итогов: ушедшая из видимых и не начатая строка снимается с очереди и с «запрошенных», идущая остаётся запрошенной, новая — в конец', () => {
    // Идут 640–643 (в asked, не в очереди), ждут 646 и 704.
    const state = { queue: ['t-646', 't-704'], asked: new Set(['t-640', 't-641', 't-642', 't-643', 't-646', 't-704']) }
    const narrowed = reconcileResultQueue(state, ['t-642'])
    assert.deepEqual(narrowed.queue, [], 'ждавшие в очереди сняты')
    assert.deepEqual([...narrowed.asked].sort(), ['t-640', 't-641', 't-642', 't-643'], 'идущие запросы остаются запрошенными, снятые — нет')
    assert.deepEqual(state.queue, ['t-646', 't-704'], 'исходное состояние не меняется')
    // Вернулись все шесть: снятые читаются заново, идущие и прочитанные — нет.
    const back = reconcileResultQueue(narrowed, ['t-640', 't-641', 't-642', 't-643', 't-646', 't-704'])
    assert.deepEqual(back.queue, ['t-646', 't-704'])
    assert.equal(back.asked.size, 6)
    // Те же строки ещё раз — ничего нового.
    assert.deepEqual(reconcileResultQueue(back, ['t-646', 't-704', 't-640']).queue, ['t-646', 't-704'])
    // Часть очереди видна, часть нет; порядок видимых сохраняется.
    assert.deepEqual(reconcileResultQueue({ queue: ['a', 'b', 'c'], asked: new Set(['a', 'b', 'c']) }, ['c', 'a', 'd']).queue, ['a', 'c', 'd'])
  })

  it('чьи итоги: организация, учётка просмотра и версия списка — разные ключи; у подрядчика учётки нет', () => {
    assert.equal(resultScope('cp-1', null, 2), 'cp-1||2')
    assert.notEqual(resultScope('cp-1', 'acc-1', 2), resultScope('cp-1', 'acc-2', 2), 'другая учётка — итоги заново')
    assert.notEqual(resultScope('cp-1', 'acc-1', 2), resultScope('cp-2', 'acc-1', 2), 'другая организация — итоги заново')
    assert.notEqual(resultScope('cp-1', 'acc-1', 2), resultScope('cp-1', 'acc-1', 3), 'реестр перечитан — итоги заново')
    assert.equal(resultScope(null, undefined, 0), '||0')
  })
})
