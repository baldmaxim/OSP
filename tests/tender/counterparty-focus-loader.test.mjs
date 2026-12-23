// Загрузчик отчёта «Контур.Фокус» (focusLoader.js, без React и браузера): состояния, сверка по версии, отмена и запоздалые ответы.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setImmediate } from 'node:timers'
import { BACKOFF_EVERY, createFocusLoader } from '../../src/components/counterparty/focus/focusLoader.js'
import { IDLE_EVERY } from '../../src/api/tablePolling.js'
import { emitFocusImportApplied, subscribeFocusImportApplied } from '../../src/components/counterparty/focus/focusEvents.js'

const CARD = 'cp-a'
const REPORT_1 = { reportDate: '2026-12-01', marker: 'первый' }
const REPORT_2 = { reportDate: '2026-12-08', marker: 'второй' }
const ready = (report, version, id = CARD) => ({ id, version, state: 'ready', report })
const failure = (status, code = null, extra = {}) => Object.assign(new Error(`сбой ${status}`), { status, code, network: status === 0, idle: false, ...extra })

// Транспорт с ручным управлением ответами: каждый вызов — отложенный ответ; отмена по сигналу рвёт запрос, как fetch.
// ignoreAbort — транспорт, не заметивший отмену: ответ всё равно приходит (так проверяется защита самого загрузчика).
function harness(cardId = CARD, { ignoreAbort = false, initial } = {}) {
  const calls = []
  const views = []
  const states = []
  const textStates = []
  const getCard = (id, { version, texts, signal } = {}) => new Promise((resolve, reject) => {
    const call = { id, version, texts, signal, resolve, reject }
    calls.push(call)
    if (!ignoreAbort) signal?.addEventListener('abort', () => reject(new DOMException('Запрос отменён', 'AbortError')))
  })
  const loader = createFocusLoader({
    getCard, cardId, initial, onChange: (view) => views.push(view), onState: (state) => states.push(state), onTexts: (state) => textStates.push(state),
  })
  return { calls, views, states, textStates, loader, last: () => views.at(-1), tick: () => new Promise((resolve) => setImmediate(resolve)) }
}

describe('Загрузчик «Контур.Фокус»: первое чтение', () => {
  it('показывает отчёт по ответу сервера и запоминает версию для сверки', async () => {
    const h = harness()
    h.loader.load()
    assert.equal(h.calls.length, 1)
    assert.equal(h.calls[0].version, undefined, 'первое чтение — без версии')
    assert.deepEqual(h.loader.snapshot(), { status: 'loading', report: null })
    h.calls[0].resolve(ready(REPORT_1, 'v1'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'ready', report: REPORT_1 })

    h.loader.poll()
    assert.equal(h.calls[1].version, 'v1')
  })

  it('различает «нет ИНН» и «нет отчёта» по ответу сервера', async () => {
    for (const state of ['no-inn', 'empty']) {
      const h = harness()
      h.loader.load()
      h.calls[0].resolve({ id: CARD, version: 'v1', state, report: null })
      await h.tick()
      assert.deepEqual(h.last(), { status: state, report: null })
      h.loader.poll()
      assert.equal(h.calls[1].version, 'v1', `версия ${state} тоже идёт в сверку`)
    }
  })

  it('чужой id, неизвестное состояние и «ready» без отчёта — не отчёт: сбой первого чтения', async () => {
    for (const answer of [ready(REPORT_1, 'v', 'cp-other'), { id: CARD, version: 'v', state: 'weird', report: null },
      { id: CARD, version: 'v', state: 'ready', report: null }, { id: CARD, version: 'v', unchanged: true }]) {
      const h = harness()
      h.loader.load()
      h.calls[0].resolve(answer)
      await h.tick()
      assert.deepEqual(h.last(), { status: 'error', report: null }, JSON.stringify(answer))
    }
  })

  it('идентификатор в ответе сравнивается без учёта регистра', async () => {
    const h = harness('3F2A0000-0000-4000-8000-000000000001')
    h.loader.load()
    h.calls[0].resolve(ready(REPORT_1, 'v1', '3f2a0000-0000-4000-8000-000000000001'))
    await h.tick()
    assert.equal(h.last().status, 'ready')
  })
})

describe('Загрузчик «Контур.Фокус»: сверка', () => {
  async function shown(h, report = REPORT_1, version = 'v1') {
    h.loader.load()
    h.calls.at(-1).resolve(ready(report, version))
    await h.tick()
  }

  it('«не изменилось» оставляет отчёт и не будит экран', async () => {
    const h = harness()
    await shown(h)
    const before = h.views.length
    h.loader.poll()
    h.calls[1].resolve({ id: CARD, version: 'v1', unchanged: true })
    await h.tick()
    assert.equal(h.views.length, before, 'экран не перерисовывается')
    assert.equal(h.loader.snapshot().report, REPORT_1)
    h.loader.poll()
    assert.equal(h.calls[2].version, 'v1')
  })

  it('изменившийся отчёт приходит целиком, версия обновляется', async () => {
    const h = harness()
    await shown(h)
    h.loader.poll()
    h.calls[1].resolve(ready(REPORT_2, 'v2'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'ready', report: REPORT_2 })
    h.loader.poll()
    assert.equal(h.calls[2].version, 'v2')
  })

  it('«пусто → отчёт» и «отчёт → нет ИНН» видны на следующей сверке', async () => {
    const h = harness()
    h.loader.load()
    h.calls[0].resolve({ id: CARD, version: 'v1', state: 'empty', report: null })
    await h.tick()
    h.loader.poll()
    h.calls[1].resolve(ready(REPORT_1, 'v2'))
    await h.tick()
    assert.equal(h.last().status, 'ready')
    h.loader.poll()
    h.calls[2].resolve({ id: CARD, version: 'v3', state: 'no-inn', report: null })
    await h.tick()
    assert.deepEqual(h.last(), { status: 'no-inn', report: null })
  })

  it('одинаковые ожидающие сверки не дублируются', async () => {
    const h = harness()
    await shown(h)
    const first = h.loader.poll()
    const second = h.loader.poll({ interval: true })
    assert.equal(h.calls.length, 2, 'вторая сверка пришла к уже идущей')
    assert.equal(first, second)
    h.calls[1].resolve({ id: CARD, version: 'v1', unchanged: true })
    await first
    h.loader.poll()
    assert.equal(h.calls.length, 3, 'после ответа — новая сверка')
  })

  it('первое чтение, ещё не ответившее, не заменяется сверкой', async () => {
    const h = harness()
    h.loader.load()
    h.loader.poll()
    assert.equal(h.calls.length, 1)
  })

  it('сбой сверки не стирает показанный отчёт; следующая сверка идёт с прежней версией', async () => {
    const h = harness()
    await shown(h)
    for (const reason of [failure(0, null, { network: true }), failure(500), failure(503, 'OSP_FOCUS_UNAVAILABLE'), failure(401, 'OSP_SESSION_REVOKED'), failure(429)]) {
      h.loader.poll()
      h.calls.at(-1).reject(reason)
      await h.tick()
      assert.deepEqual(h.loader.snapshot(), { status: 'ready', report: REPORT_1 }, `status ${reason.status}`)
    }
    h.loader.poll()
    assert.equal(h.calls.at(-1).version, 'v1')
  })

  it('пауза простоя (синтетический 401) не меняет ничего ни в отчёте, ни в загрузке', async () => {
    const h = harness()
    await shown(h)
    h.loader.poll()
    h.calls[1].reject(failure(401, 'OSP_IDLE', { idle: true }))
    await h.tick()
    assert.deepEqual(h.loader.snapshot(), { status: 'ready', report: REPORT_1 })

    const first = harness()
    first.loader.load()
    first.calls[0].reject(failure(401, 'OSP_IDLE', { idle: true }))
    await first.tick()
    assert.deepEqual(first.loader.snapshot(), { status: 'loading', report: null }, 'первое чтение на паузе — всё ещё загрузка, не «нет доступа»')
    first.loader.poll()
    assert.equal(first.calls.length, 2, 'следующая сверка повторяет чтение')
  })
})

describe('Загрузчик «Контур.Фокус»: доступ, удаление, сбои', () => {
  async function shown(h) {
    h.loader.load()
    h.calls.at(-1).resolve(ready(REPORT_1, 'v1'))
    await h.tick()
  }

  it('403 убирает отчёт: «нет прав»; интервальная сверка после этого молчит, возврат из фона проверяет', async () => {
    const h = harness()
    await shown(h)
    h.loader.poll({ interval: true })
    h.calls[1].reject(failure(403, 'OSP_FORBIDDEN'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'forbidden', report: null })
    assert.equal(h.loader.poll({ interval: true }), null)
    assert.equal(h.calls.length, 2)
    h.loader.poll()
    assert.equal(h.calls.length, 3, 'возврат из фона проверяет заново')
    assert.equal(h.calls[2].version, undefined, 'версия забыта вместе с отчётом')
    h.calls[2].resolve(ready(REPORT_2, 'v9'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'ready', report: REPORT_2 }, 'право вернули — отчёт вернулся')
  })

  it('404 с кодом OSP_NOT_FOUND — карточка недоступна; 404 без кода — сбой, а не «удалена»', async () => {
    const gone = harness()
    await shown(gone)
    gone.loader.poll()
    gone.calls[1].reject(failure(404, 'OSP_NOT_FOUND'))
    await gone.tick()
    assert.deepEqual(gone.last(), { status: 'unavailable', report: null })
    assert.equal(gone.loader.poll({ interval: true }), null)

    const noRoute = harness()
    noRoute.loader.load()
    noRoute.calls[0].reject(failure(404, null))
    await noRoute.tick()
    assert.deepEqual(noRoute.last(), { status: 'error', report: null })
  })

  it('сбой первого чтения — «error»; «Повторить» показывает загрузку и читает заново', async () => {
    const h = harness()
    h.loader.load()
    h.calls[0].reject(failure(0, null, { network: true }))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'error', report: null })

    h.loader.retry()
    assert.deepEqual(h.last(), { status: 'loading', report: null })
    assert.equal(h.calls.length, 2)
    h.calls[1].resolve(ready(REPORT_1, 'v1'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'ready', report: REPORT_1 })
  })

  it('в состоянии «error» сверка по интервалу повторяет чтение сама', async () => {
    const h = harness()
    h.loader.load()
    h.calls[0].reject(failure(503, 'OSP_FOCUS_UNAVAILABLE'))
    await h.tick()
    h.loader.poll({ interval: true })
    assert.equal(h.calls.length, 2)
    h.calls[1].resolve({ id: CARD, version: 'v1', state: 'empty', report: null })
    await h.tick()
    assert.equal(h.last().status, 'empty')
  })

  it('временный сбой не стирает «нет доступа» и «карточка недоступна»', async () => {
    const h = harness()
    await shown(h)
    h.loader.poll()
    h.calls[1].reject(failure(403))
    await h.tick()
    h.loader.poll()
    h.calls[2].reject(failure(500))
    await h.tick()
    assert.deepEqual(h.loader.snapshot(), { status: 'forbidden', report: null })
  })
})

describe('Загрузчик «Контур.Фокус»: отмена и запоздалые ответы', () => {
  it('запоздалый ответ отпущенного загрузчика (другая карточка или учётка) не показывается', async () => {
    const a = harness('cp-a', { ignoreAbort: true })
    const b = harness('cp-b')
    a.loader.load()
    b.loader.load()
    a.loader.dispose()
    assert.equal(a.calls[0].signal.aborted, true, 'прежний запрос отменён на транспорте')
    // Транспорт отмену проигнорировал и всё же отдал ответ.
    a.calls[0].resolve(ready({ marker: 'данные А' }, 'va', 'cp-a'))
    b.calls[0].resolve(ready({ marker: 'данные Б' }, 'vb', 'cp-b'))
    await b.tick()
    assert.equal(a.views.length, 0, 'у А ничего не дошло до экрана')
    assert.deepEqual(b.last(), { status: 'ready', report: { marker: 'данные Б' } })
  })

  it('ответ отменённой сверки не принимается даже при обходе отмены', async () => {
    const h = harness(CARD, { ignoreAbort: true })
    h.loader.load()
    h.calls[0].resolve(ready(REPORT_1, 'v1'))
    await h.tick()
    h.loader.poll()
    const stale = h.calls[1]
    h.loader.refresh()
    assert.equal(stale.signal.aborted, true)
    assert.equal(h.calls.length, 3)
    stale.resolve(ready({ marker: 'устаревший' }, 'v-old'))
    h.calls[2].resolve(ready(REPORT_2, 'v2'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'ready', report: REPORT_2 })
    assert.equal(h.views.some((view) => view.report?.marker === 'устаревший'), false)
  })

  it('старый ответ первого чтения не затирает более свежий ответ нового запроса', async () => {
    const h = harness(CARD, { ignoreAbort: true })
    h.loader.load()
    h.loader.refresh()
    h.calls[1].resolve(ready(REPORT_2, 'v2'))
    await h.tick()
    h.calls[0].resolve(ready(REPORT_1, 'v1'))
    await h.tick()
    assert.deepEqual(h.last(), { status: 'ready', report: REPORT_2 })
  })

  it('после dispose ничто не запускается и не меняется', async () => {
    const h = harness()
    h.loader.load()
    h.loader.dispose()
    assert.equal(h.loader.poll(), null)
    assert.equal(h.loader.refresh(), null)
    assert.equal(h.loader.retry(), null)
    assert.equal(h.calls.length, 1)
    assert.equal(h.views.length, 0)
  })

  it('«импорт применён»: начатая сверка отменяется, запускается одна новая — с известной версией', async () => {
    const h = harness()
    h.loader.load()
    h.calls[0].resolve(ready(REPORT_1, 'v1'))
    await h.tick()
    const unsubscribe = subscribeFocusImportApplied(() => h.loader.refresh())
    try {
      h.loader.poll()
      emitFocusImportApplied()
      emitFocusImportApplied()
      assert.equal(h.calls.length, 4, 'каждое событие отменяет прежнюю и начинает одну новую')
      assert.deepEqual(h.calls.slice(1).map((c) => c.signal.aborted), [true, true, false], 'живой остаётся только последний запрос')
      assert.equal(h.calls[3].version, 'v1')
      h.calls[3].resolve(ready(REPORT_2, 'v2'))
      await h.tick()
      assert.deepEqual(h.last(), { status: 'ready', report: REPORT_2 })
    } finally {
      unsubscribe()
    }
    emitFocusImportApplied()
    assert.equal(h.calls.length, 4, 'после отписки событие ничего не запускает')
  })

  it('ошибка слушателя события не мешает остальным', () => {
    const quiet = console.error
    console.error = () => {}
    let reached = false
    const off = [subscribeFocusImportApplied(() => { throw new Error('сбой слушателя') }), subscribeFocusImportApplied(() => { reached = true })]
    try {
      emitFocusImportApplied()
    } finally {
      off.forEach((fn) => fn())
      console.error = quiet
    }
    assert.equal(reached, true)
  })
})

describe('Загрузчик «Контур.Фокус»: память открытой карточки', () => {
  it('отчёт из памяти показан сразу, первое чтение идёт сверкой по его version', async () => {
    const h = harness(CARD, { initial: { status: 'ready', report: REPORT_1, version: 'v1' } })
    assert.deepEqual(h.loader.snapshot(), { status: 'ready', report: REPORT_1 })
    h.loader.load()
    assert.equal(h.calls[0].version, 'v1')
    h.calls[0].resolve({ id: CARD, version: 'v1', unchanged: true })
    await h.tick()
    assert.deepEqual(h.loader.snapshot(), { status: 'ready', report: REPORT_1 })
    assert.equal(h.views.length, 0, 'экран не перерисовывается')
    assert.equal(h.states.length, 0, 'и память не переписывается')
  })

  it('изменившийся отчёт заменяет память целиком, версия в состоянии обновляется', async () => {
    const h = harness(CARD, { initial: { status: 'ready', report: REPORT_1, version: 'v1' } })
    h.loader.load()
    h.calls[0].resolve(ready(REPORT_2, 'v2'))
    await h.tick()
    assert.deepEqual(h.states, [{ status: 'ready', report: REPORT_2, version: 'v2' }])
  })

  it('смена одной лишь версии при том же состоянии тоже попадает в память («нет отчёта» → «нет отчёта»)', async () => {
    const h = harness(CARD, { initial: { status: 'empty', report: null, version: 'v1' } })
    h.loader.load()
    h.calls[0].resolve({ id: CARD, version: 'v2', state: 'empty', report: null })
    await h.tick()
    assert.deepEqual(h.states, [{ status: 'empty', report: null, version: 'v2' }])
    assert.equal(h.views.length, 0)
  })

  it('403, 404 и «Повторить» меняют состояние на не-данные: память можно очистить', async () => {
    const h = harness(CARD, { initial: { status: 'ready', report: REPORT_1, version: 'v1' } })
    h.loader.load()
    h.calls[0].reject(failure(403))
    await h.tick()
    assert.equal(h.states.at(-1).status, 'forbidden')
    assert.equal(h.states.at(-1).version, null)
    h.loader.retry()
    assert.equal(h.states.at(-1).status, 'loading')
  })

  it('«ready» без отчёта и чужие состояния в памяти не принимаются — загрузчик начинает с загрузки', () => {
    for (const initial of [{ status: 'ready', report: null, version: 'v1' }, { status: 'error', report: null, version: 'v1' }, { status: 'weird' }]) {
      const h = harness(CARD, { initial })
      assert.deepEqual(h.loader.snapshot(), { status: 'loading', report: null })
    }
  })
})

describe('Загрузчик «Контур.Фокус»: темп сверки', () => {
  async function shown(h) {
    h.loader.load()
    h.calls.at(-1).resolve(ready(REPORT_1, 'v1'))
    await h.tick()
  }
  const ticks = (h, count, options) => { for (let i = 0; i < count; i += 1) h.loader.poll({ interval: true, ...options }) }

  it('оставленная без действий вкладка сверяется каждый IDLE_EVERY-й такт, как опрос таблиц', async () => {
    const h = harness()
    await shown(h)
    ticks(h, IDLE_EVERY * 2, { idle: true })
    // Ответы не приходят, поэтому дубли склеены; считаем отправленные запросы по отменам: сверка одна на пять тактов.
    assert.equal(h.calls.length, 2, 'один запрос из первых IDLE_EVERY тактов — и он ещё ожидает ответа')
    h.calls[1].resolve({ id: CARD, version: 'v1', unchanged: true })
    await h.tick()
    ticks(h, IDLE_EVERY - 1, { idle: true })
    assert.equal(h.calls.length, 2, 'в пределах следующей пятёрки — молчание до пятого такта')
    ticks(h, 1, { idle: true })
    assert.equal(h.calls.length, 3)
  })

  it('на каждом такте при действиях пользователя — сверка; ожившая вкладка сразу возвращается к обычному темпу', async () => {
    const h = harness()
    await shown(h)
    ticks(h, 3, { idle: true })
    assert.equal(h.calls.length, 1, 'три такта простоя ещё ничего не отправили')
    h.loader.poll({ interval: true, idle: false })
    assert.equal(h.calls.length, 2)
    h.calls[1].resolve({ id: CARD, version: 'v1', unchanged: true })
    await h.tick()
    h.loader.poll({ interval: true, idle: false })
    assert.equal(h.calls.length, 3, 'счёт простоя сброшен действием пользователя')
  })

  it('простой не замедляет первое чтение и повтор после сбоя', async () => {
    const h = harness()
    h.loader.load()
    h.calls[0].reject(failure(500))
    await h.tick()
    h.loader.poll({ interval: true, idle: true })
    assert.equal(h.calls.length, 2, 'в «error» без данных простой такты не пропускает')
  })

  it('«error» при недоступном сервере: отступ BACKOFF_EVERY тактов, возврат из фона и «Повторить» его снимают', async () => {
    const reasons = [failure(0, null, { network: true, unavailable: true }), failure(503, 'OSP_FOCUS_UNAVAILABLE', { unavailable: true }), failure(502, null, { unavailable: true }), failure(401, null)]
    for (const reason of reasons) {
      const h = harness()
      h.loader.load()
      h.calls[0].reject(reason)
      await h.tick()
      assert.equal(h.last().status, 'error')
      ticks(h, BACKOFF_EVERY - 1)
      assert.equal(h.calls.length, 1, `${reason.status}: до пятого такта запросов нет`)
      h.loader.poll({ interval: true })
      assert.equal(h.calls.length, 2, `${reason.status}: на пятом такте — один запрос`)
      h.calls[1].reject(reason)
      await h.tick()

      // Вернулись из фона: сразу запрос, и темп снова обычный.
      h.loader.poll()
      assert.equal(h.calls.length, 3, 'возврат из фона не ждёт тактов')
      h.calls[2].reject(failure(500))
      await h.tick()
      h.loader.poll({ interval: true })
      assert.equal(h.calls.length, 4, 'после прочего сбоя (500) отступа нет')
    }
  })

  it('401 с кодом сессии и 500 — не отступ: сверка каждый такт', async () => {
    for (const reason of [failure(500), failure(401, 'OSP_SESSION_REVOKED'), failure(429)]) {
      const h = harness()
      h.loader.load()
      h.calls[0].reject(reason)
      await h.tick()
      h.loader.poll({ interval: true })
      assert.equal(h.calls.length, 2, String(reason.status))
    }
  })

  it('«Повторить» снимает отступ и после успеха он не возвращается', async () => {
    const h = harness()
    h.loader.load()
    h.calls[0].reject(failure(503, 'OSP_FOCUS_UNAVAILABLE', { unavailable: true }))
    await h.tick()
    h.loader.poll({ interval: true })
    assert.equal(h.calls.length, 1, 'отступ действует')
    h.loader.retry()
    h.calls[1].reject(failure(500))
    await h.tick()
    h.loader.poll({ interval: true })
    assert.equal(h.calls.length, 3, 'после «Повторить» и обычного сбоя — каждый такт')
  })

  it('отступ действует только в «error»: показанный отчёт сверяется в обычном темпе даже при недоступном сервере', async () => {
    const h = harness()
    await shown(h)
    h.loader.poll({ interval: true })
    h.calls[1].reject(failure(503, 'OSP_FOCUS_UNAVAILABLE', { unavailable: true }))
    await h.tick()
    h.loader.poll({ interval: true })
    assert.equal(h.calls.length, 3)
  })
})

describe('Загрузчик «Контур.Фокус»: тексты судов тяжёлого отчёта', () => {
  const LIGHT = { reportDate: '2026-12-01', details: { caseTextsOmitted: true } }
  const FULL = { reportDate: '2026-12-01', details: { marker: 'с текстами' } }
  async function shown(h, report = LIGHT) {
    h.loader.load()
    h.calls[0].resolve(ready(report, 'v1'))
    await h.tick()
  }

  it('запрашиваются один раз: без version и с texts; дальше — сверка по версии с texts', async () => {
    const h = harness()
    await shown(h)
    assert.equal(h.calls[0].texts, undefined, 'обычное чтение — без texts')
    h.loader.loadTexts()
    h.loader.loadTexts()
    assert.equal(h.calls.length, 2, 'второй вызов во время загрузки запроса не добавляет')
    assert.deepEqual([h.calls[1].version, h.calls[1].texts], [undefined, true])
    h.loader.poll()
    assert.equal(h.calls.length, 2, 'сверка не обрывает запрос текстов')
    h.calls[1].resolve(ready(FULL, 'v1'))
    await h.tick()
    assert.deepEqual(h.textStates, ['loading', 'idle'])
    assert.deepEqual(h.last(), { status: 'ready', report: FULL })
    h.loader.loadTexts()
    assert.equal(h.calls.length, 2, 'тексты уже есть')
    h.loader.poll()
    assert.deepEqual([h.calls[2].version, h.calls[2].texts], ['v1', true], 'изменившийся отчёт придёт сразу с текстами')
  })

  it('сбой — состояние «error», показанный отчёт на месте, сам не повторяется; повтор — по loadTexts()', async () => {
    const h = harness()
    await shown(h)
    h.loader.loadTexts()
    h.calls[1].reject(failure(500))
    await h.tick()
    assert.deepEqual(h.textStates, ['loading', 'error'])
    assert.deepEqual(h.loader.snapshot(), { status: 'ready', report: LIGHT })
    h.loader.poll({ interval: true })
    assert.equal(h.calls[2].version, 'v1', 'сверка идёт по версии, тексты повторно не тянет')
    h.calls[2].resolve({ id: CARD, version: 'v1', unchanged: true })
    await h.tick()
    assert.deepEqual(h.textStates, ['loading', 'error'])
    h.loader.loadTexts()
    assert.deepEqual([h.calls[3].version, h.calls[3].texts], [undefined, true])
    h.calls[3].resolve(ready(FULL, 'v1'))
    await h.tick()
    assert.deepEqual(h.textStates, ['loading', 'error', 'loading', 'idle'])
  })

  it('отчёт без пометки, не «ready» и отпущенный загрузчик текстов не запрашивают', async () => {
    const h = harness()
    assert.equal(h.loader.loadTexts(), null, 'ещё грузится')
    await shown(h, FULL)
    assert.equal(h.loader.loadTexts(), null)
    assert.equal(h.calls.length, 1)
    const gone = harness()
    await shown(gone)
    gone.loader.dispose()
    assert.equal(gone.loader.loadTexts(), null)
    assert.equal(gone.calls.length, 1)
  })
})
