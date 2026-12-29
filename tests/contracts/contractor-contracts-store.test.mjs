// Черновик просмотра раздела «Договоры» (pages/contractor-contracts/model/store.js поверх services/cabinetPreview.js): акты КС
// и заявки в памяти страницы. Без браузера и без запросов.
import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { cabinetSandbox, setCabinetPreview } from '../../src/services/cabinetPreview.js'
import * as store from '../../src/pages/contractor-contracts/model/store.js'
import { scanMarks, signedChange } from '../../src/pages/contractor-contracts/model/contracts.js'
import { nextPeriod, shiftPeriod, todayIso } from '../../src/pages/contractor-contracts/model/format.js'

const CURRENT = todayIso().slice(0, 7)
const START = shiftPeriod(CURRENT, -3)
const MB = 1024 * 1024
const file = (name, size = 10) => ({ name, size })

// Новый просмотр организации с прочитанным договором «c».
function preview(cp = 'cp-1') {
  setCabinetPreview(null)
  setCabinetPreview(cp)
  cabinetSandbox().contractsData.set(store.CONTRACTS_KEY, { status: 'ready', value: [{ id: 'c', start: `${START}-15`, refs: [] }], error: null })
}
const drafts = () => cabinetSandbox().contracts.c
const act = (number = 1) => drafts().acts.find((a) => a.number === number)
const request = (number = 1) => drafts().requests.find((r) => r.number === number)

let changes = 0
store.subscribe(() => { changes += 1 })

describe('акты КС в черновике просмотра', () => {
  beforeEach(() => preview())

  it('новый акт: первый месяц от начала работ, дни месяца, пустые объёмы', () => {
    assert.equal(store.createAct('c'), 1)
    const { savedAt, ...rest } = act()
    assert.match(savedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    const [year, month] = START.split('-').map(Number)
    assert.deepEqual(rest, {
      number: 1, state: 'draft', periodFrom: `${START}-01`, periodTo: `${START}-${new Date(year, month, 0).getDate()}`,
      input: {}, sources: {}, formed: false, files: [],
    })
    store.setActPeriod('c', 1, '2028-02')
    assert.deepEqual([act().periodFrom, act().periodTo], ['2028-02-01', '2028-02-29'])
  })

  it('черновик один на договор; следующий акт — за месяц после последнего предъявленного', () => {
    store.createAct('c')
    assert.equal(store.createAct('c'), 1)
    assert.equal(drafts().acts.length, 1)
    store.presentAct('c', 1, [])
    assert.equal(store.createAct('c'), 2)
    assert.equal(act(2).periodFrom, `${nextPeriod(START)}-01`)
  })

  it('неизвестный договор — акта нет', () => {
    assert.equal(store.createAct('other'), null)
    assert.equal(cabinetSandbox().contracts.other, undefined)
  })

  it('отметки «из файла»: загрузка ставит всем строкам, ручной ввод снимает у своей', () => {
    store.createAct('c')
    store.setActInput('c', 1, { r1: '1', r2: '2' })
    assert.deepEqual(act().sources, { r1: 'xlsx', r2: 'xlsx' })
    store.setActQty('c', 1, 'r1', '3')
    assert.deepEqual([act().input, act().sources], [{ r1: '3', r2: '2' }, { r2: 'xlsx' }])
    store.setActInput('c', 1, {})
    assert.deepEqual([act().input, act().sources], [{}, {}])
  })

  it('новые объёмы или период — формы надо сформировать заново; файлы этого не меняют', () => {
    store.createAct('c')
    for (const edit of [
      () => store.setActQty('c', 1, 'r1', '1'),
      () => store.setActPeriod('c', 1, CURRENT),
      () => store.setActInput('c', 1, { r1: '2' }),
    ]) {
      store.formAct('c', 1)
      assert.equal(act().formed, true)
      edit()
      assert.equal(act().formed, false)
    }
    store.formAct('c', 1)
    store.addActFiles('c', 1, [file('скан.pdf')])
    assert.equal(act().formed, true)
  })

  it('файлы: одинаковые имена получают номер, больше 50 МБ не принимаются и названы', () => {
    store.createAct('c')
    assert.deepEqual(store.addActFiles('c', 1, [file('скан.pdf'), file('скан.pdf'), file('без расширения')]), [])
    assert.deepEqual(store.addActFiles('c', 1, [file('скан.pdf'), file('без расширения'), file('большой.pdf', 50 * MB + 1), file('предел.pdf', 50 * MB)]), ['большой.pdf'])
    assert.deepEqual(act().files.map((f) => f.name),
      ['скан.pdf', 'скан (2).pdf', 'без расширения', 'скан (3).pdf', 'без расширения (2)', 'предел.pdf'])
    const [first] = act().files
    assert.deepEqual([typeof first.id, first.size, first.file.name], ['string', 10, 'скан.pdf'])
    assert.equal(new Set(act().files.map((f) => f.id)).size, 6)
    store.removeActFile('c', 1, first.id)
    assert.equal(act().files.length, 5)
    assert.ok(!act().files.some((f) => f.id === first.id))
  })

  it('предъявленный акт хранит свой снимок строк и не меняется никаким действием', () => {
    store.createAct('c')
    store.setActQty('c', 1, 'r1', '1')
    store.addActFiles('c', 1, [file('скан.pdf')])
    const lines = [{ psdcRowId: 'r1', volume: 1, amount: 100 }]
    store.presentAct('c', 1, lines)
    lines[0].amount = 999
    lines.push({})
    assert.deepEqual(act().lines, [{ psdcRowId: 'r1', volume: 1, amount: 100 }])
    assert.equal(act().state, 'presented')
    assert.equal(act().input, undefined)
    assert.match(act().presentedAt, /^\d{4}-\d{2}-\d{2}T/)

    const before = cabinetSandbox().contracts
    const seen = changes
    store.setActPeriod('c', 1, CURRENT)
    store.setActQty('c', 1, 'r1', '5')
    store.setActInput('c', 1, { r1: '5' })
    store.formAct('c', 1)
    store.addActFiles('c', 1, [file('ещё.pdf')])
    store.removeActFile('c', 1, act().files[0].id)
    store.presentAct('c', 1, [])
    store.deleteAct('c', 1)
    assert.equal(cabinetSandbox().contracts, before)
    assert.equal(changes, seen)
  })

  it('черновик удаляется', () => {
    store.createAct('c')
    store.deleteAct('c', 1)
    assert.deepEqual(drafts().acts, [])
  })

  it('объект черновиков не меняется на месте, а заменяется; подписчики узнают', () => {
    store.createAct('c')
    const before = cabinetSandbox().contracts
    const copy = structuredClone(before)
    const seen = changes
    store.setActQty('c', 1, 'r1', '1')
    assert.notEqual(cabinetSandbox().contracts, before)
    assert.deepEqual(before, copy)
    assert.equal(changes, seen + 1)
  })
})

describe('сканы акта после правки объёмов и периода', () => {
  // Имя → отметка файла, как она написана на экране.
  const marks = () => scanMarks(act()).map((mark, i) => [act().files[i].name, signedChange([mark])])
  const VOLUMES = 'объёмы изменены после подписания'
  const PERIOD = 'период изменён после подписания'
  const BOTH = 'объёмы и период изменены после подписания'
  const attach = (name) => store.addActFiles('c', 1, [file(name)])
  const type = (rowId, ...texts) => texts.forEach((text) => store.setActQty('c', 1, rowId, text))
  const same = () => assert.deepEqual(marks(), [['a.pdf', '']])
  let signedPeriod

  beforeEach(() => {
    preview()
    store.createAct('c')
    type('r1', '10')
    attach('a.pdf')
    signedPeriod = act().periodFrom.slice(0, 7)
  })

  it('другой объём отмечен, вернувшийся подписанный — нет: набор заново, стирание, запись иначе', () => {
    same()
    type('r1', '12')
    assert.deepEqual(marks(), [['a.pdf', VOLUMES]])
    type('r1', '10')
    same()
    // «10» поверх «10» по клавише проходит через «1»; стёрли и набрали снова; та же величина другими знаками.
    type('r1', '1')
    assert.deepEqual(marks(), [['a.pdf', VOLUMES]])
    type('r1', '10', '', '10', '10,0', ' 10 ')
    same()
    type('r1', 'пять')
    assert.deepEqual(marks(), [['a.pdf', VOLUMES]])
  })

  it('строка без объёма и тогда и сейчас — не отличие, новый объём и пропавший — отличие', () => {
    type('r2', '0')
    same()
    type('r2', '')
    same()
    type('r2', '1')
    assert.deepEqual(marks(), [['a.pdf', VOLUMES]])
    // Загрузка КС-2 заменяет объёмы целиком: строки, которых в ней нет, сравниваются как пустые.
    store.setActInput('c', 1, { r1: '10' })
    same()
    store.setActInput('c', 1, {})
    assert.deepEqual(marks(), [['a.pdf', VOLUMES]])
    store.setActInput('c', 1, { r1: '10', r3: '0' })
    same()
  })

  it('период: другой отмечен, туда и обратно — нет', () => {
    store.setActPeriod('c', 1, CURRENT)
    assert.deepEqual(marks(), [['a.pdf', PERIOD]])
    store.setActPeriod('c', 1, signedPeriod)
    same()
  })

  it('сканы, приложенные при разных состояниях, отличаются каждый по-своему; общий текст называет всё', () => {
    type('r1', '11')
    attach('b.pdf')
    store.setActPeriod('c', 1, CURRENT)
    assert.deepEqual(marks(), [['a.pdf', BOTH], ['b.pdf', PERIOD]])
    assert.equal(signedChange(scanMarks(act())), BOTH)
    assert.equal(signedChange(scanMarks(act()), true), 'объёмы и период изменены')
    store.setActPeriod('c', 1, signedPeriod)
    assert.deepEqual(marks(), [['a.pdf', VOLUMES], ['b.pdf', '']])
    assert.equal(signedChange(scanMarks(act()), true), 'объёмы изменены')
    type('r1', '10')
    assert.deepEqual(marks(), [['a.pdf', ''], ['b.pdf', VOLUMES]])
  })

  it('приложенные при одном состоянии держат одни объёмы и сравниваются один раз', () => {
    attach('b.pdf')
    attach('c.pdf')
    assert.equal(new Set([act().input, ...act().files.map((f) => f.signed.input)]).size, 1)
    let reads = 0
    const input = new Proxy({ r1: '10' }, { get: (target, key) => { reads += 1; return target[key] } })
    const read = (files) => {
      reads = 0
      scanMarks({ ...act(), input, files })
      return reads
    }
    const one = read(act().files.slice(0, 1))
    assert.ok(one > 0)
    assert.equal(read(act().files), one)
  })

  it('новое формирование форм отметку не снимает, удаление файла — снимает', () => {
    type('r1', '12')
    store.formAct('c', 1)
    assert.deepEqual(marks(), [['a.pdf', VOLUMES]])
    attach('b.pdf')
    store.removeActFile('c', 1, act().files[0].id)
    assert.deepEqual(marks(), [['b.pdf', '']])
    assert.equal(act().files[0].file.name, 'b.pdf')
  })

  it('предъявленный акт хранит отметки на момент предъявления', () => {
    type('r1', '11')
    attach('b.pdf')
    store.setActPeriod('c', 1, CURRENT)
    const before = marks()
    assert.deepEqual(before, [['a.pdf', BOTH], ['b.pdf', PERIOD]])
    store.presentAct('c', 1, [])
    assert.equal(act().input, undefined)
    assert.deepEqual(marks(), before)
    assert.deepEqual(act().files.map((f) => f.file.name), ['a.pdf', 'b.pdf'])
  })
})

describe('заявки на материалы в черновике просмотра', () => {
  beforeEach(() => preview())

  it('черновиков может быть несколько; способ, реквизиты, количества и файлы', () => {
    assert.equal(store.createRequest('c'), 1)
    assert.equal(store.createRequest('c'), 2)
    store.setRequestWay('c', 2, 'rp')
    store.setRequestField('c', 2, 'supplier', 'ООО Поставщик')
    store.setRequestField('c', 2, 'invoice', '15')
    store.setRequestQty('c', 2, 'r1', '7')
    assert.deepEqual(store.addRequestFiles('c', 2, [file('счёт.pdf'), file('счёт.pdf'), file('большой.pdf', 51 * MB)]), ['большой.pdf'])
    const q = request(2)
    assert.deepEqual([q.state, q.way, q.fields, q.input, q.files.map((f) => f.name)],
      ['draft', 'rp', { supplier: 'ООО Поставщик', invoice: '15' }, { r1: '7' }, ['счёт.pdf', 'счёт (2).pdf']])
    store.removeRequestFile('c', 2, q.files[1].id)
    assert.equal(request(2).files.length, 1)
    assert.equal(request(1).way, null)
    store.deleteRequest('c', 1)
    assert.deepEqual(drafts().requests.map((r) => r.number), [2])
    assert.equal(store.createRequest('c'), 3)
  })

  it('отправленная заявка не меняется никаким действием', () => {
    store.createRequest('c')
    store.setRequestWay('c', 1, 'su10')
    store.sendRequest('c', 1, [{ psdcRowId: 'r1', volume: 1 }])
    assert.equal(request().state, 'sent')
    assert.equal(request().input, undefined)
    assert.match(request().sentAt, /^\d{4}-\d{2}-\d{2}T/)
    const before = cabinetSandbox().contracts
    store.setRequestWay('c', 1, 'rp')
    store.setRequestField('c', 1, 'note', 'x')
    store.setRequestQty('c', 1, 'r1', '2')
    store.addRequestFiles('c', 1, [file('ещё.pdf')])
    store.removeRequestFile('c', 1, 'нет')
    store.sendRequest('c', 1, [])
    store.deleteRequest('c', 1)
    assert.equal(cabinetSandbox().contracts, before)
  })
})

describe('черновик живёт, пока идёт просмотр этой организации', () => {
  it('та же организация сохраняет, другая стирает', () => {
    preview('cp-1')
    store.createRequest('c')
    setCabinetPreview('cp-1')
    assert.equal(drafts().requests.length, 1)
    setCabinetPreview('cp-2')
    assert.deepEqual(cabinetSandbox().contracts, {})
    assert.equal(cabinetSandbox().contractsData.size, 0)
    setCabinetPreview('cp-1')
    assert.deepEqual(cabinetSandbox().contracts, {})
  })

  it('вне просмотра действия ничего не делают', () => {
    preview()
    setCabinetPreview(null)
    const seen = changes
    assert.equal(store.createAct('c'), null)
    assert.equal(store.createRequest('c'), null)
    assert.deepEqual(store.addActFiles('c', 1, [file('большой.pdf', 51 * MB)]), [])
    for (const action of [store.setActPeriod, store.setActQty, store.setActInput, store.formAct, store.removeActFile, store.presentAct,
      store.deleteAct, store.setRequestWay, store.setRequestField, store.setRequestQty, store.removeRequestFile, store.sendRequest, store.deleteRequest]) {
      action('c', 1, 'x', 'y')
    }
    assert.deepEqual(store.addRequestFiles('c', 1, [file('a.pdf')]), [])
    assert.equal(changes, seen)
    assert.equal(cabinetSandbox(), null)
  })
})
