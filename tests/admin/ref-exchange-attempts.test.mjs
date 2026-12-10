// Обмен справочников: номер попытки записи (operation_id) живёт выше окна загрузки (src/utils/refExchange/attempts.js).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ATTEMPT_TTL_MS, createAttemptStore, fingerprintOf } from '../../src/utils/refExchange/attempts.js'

const args = (price = 10) => ({
  p_kind: 'kp_rates',
  p_file: { name: 'книга.xlsx', rows_total: 2, excluded: 0, unchanged: 0 },
  p_rows: [{ op: 'insert', values: { item_name: 'Труба', price } }, { op: 'insert', values: { item_name: 'Кабель', price: 5 } }],
})
const memoryStorage = () => {
  const data = new Map()
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), data }
}

describe('Номер попытки записи', () => {
  it('отпечаток: тот же запрос — тот же отпечаток, любое изменение строк или файла — другой', () => {
    assert.equal(fingerprintOf(args()), fingerprintOf(args()))
    assert.notEqual(fingerprintOf(args()), fingerprintOf(args(11)))
    const renamed = args()
    renamed.p_file.name = 'другая.xlsx'
    assert.notEqual(fingerprintOf(args()), fingerprintOf(renamed))
    const excluded = args()
    excluded.p_file.excluded = 1
    assert.notEqual(fingerprintOf(args()), fingerprintOf(excluded))
    assert.match(fingerprintOf(args()), /^\d+-[0-9a-z]+-[0-9a-z]+$/)
  })

  it('тот же отпечаток — тот же номер, другой отпечаток — новый; после окончательного ответа номер забывается', () => {
    const ids = ['id-1', 'id-2', 'id-3']
    const store = createAttemptStore({ uuid: () => ids.shift() })
    const a = fingerprintOf(args())
    const b = fingerprintOf(args(11))
    assert.equal(store.peek(a), null)
    assert.equal(store.idFor(a), 'id-1')
    assert.equal(store.idFor(a), 'id-1', 'повтор после обрыва — тот же номер')
    assert.equal(store.peek(a), 'id-1')
    assert.equal(store.idFor(b), 'id-2', 'изменённый план — новая попытка')
    store.forget(a)
    assert.equal(store.peek(a), null)
    assert.equal(store.idFor(a), 'id-3', 'после окончательного ответа — новая попытка')
    assert.equal(store.peek(b), 'id-2', 'чужая попытка не тронута')
  })

  it('переживает закрытие окна и перезагрузку вкладки: второй экземпляр на том же хранилище видит тот же номер', () => {
    const storage = memoryStorage()
    const first = createAttemptStore({ storage, uuid: () => 'id-a' })
    const fp = fingerprintOf(args())
    assert.equal(first.idFor(fp), 'id-a')
    const second = createAttemptStore({ storage, uuid: () => 'id-b' })
    assert.equal(second.idFor(fp), 'id-a')
    second.forget(fp)
    assert.equal(createAttemptStore({ storage, uuid: () => 'id-c' }).idFor(fp), 'id-c')
  })

  it('записи старше суток отбрасываются; испорченное и недоступное хранилище не ломает работу', () => {
    let t = 1_000_000
    const storage = memoryStorage()
    const store = createAttemptStore({ storage, now: () => t, uuid: () => `id-${t}` })
    const fp = fingerprintOf(args())
    assert.equal(store.idFor(fp), 'id-1000000')
    t += ATTEMPT_TTL_MS - 1
    assert.equal(store.idFor(fp), 'id-1000000')
    t += 2
    assert.equal(store.idFor(fp), `id-${t}`, 'через сутки — новая попытка')

    const broken = memoryStorage()
    broken.setItem('osp:refExchangeAttempts', '{не json')
    const fromBroken = createAttemptStore({ storage: broken, uuid: () => 'id-x' })
    assert.equal(fromBroken.idFor(fp), 'id-x')
    const throwing = { getItem() { throw new Error('нет доступа') }, setItem() { throw new Error('нет доступа') } }
    const inMemory = createAttemptStore({ storage: throwing, uuid: () => 'id-m' })
    assert.equal(inMemory.idFor(fp), 'id-m')
    assert.equal(inMemory.idFor(fp), 'id-m', 'без хранилища — в памяти вкладки')
  })
})
