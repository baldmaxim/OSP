// Загрузка файла заявки в Signal: чистые правила окна (src/utils/signalUpload.js) и клиент /api/signal/requests/:id/upload
// (src/api/signalClient.js, fetch — подставной). Окно в браузере — tests/tender/doc-check-signal-upload.test.mjs; сервер —
// tests/osp-api/signal-upload*.test.mjs. Правила имён совпадают с серверными (uploadName в server/osp-api/src/lib/signalUpload.js).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  UPLOAD_MAX_CHAIN, UPLOAD_STEP_TEXT, addLink, attemptKeyFor, dropLastLink, pathSegments, pathText, suggestUploadName, uploadFailure, uploadNameError,
  uploadNameKey, uploadOutcome,
} from '../../src/utils/signalUpload.js'
import { SignalApiError, createSignalClient } from '../../src/api/signalClient.js'
import { nameKey, suggestName, uploadName } from '../../server/osp-api/src/lib/signalUpload.js'

describe('правила имён: окно и сервер одинаковы', () => {
  it('годные и негодные имена', () => {
    for (const ok of ['Акт.pdf', '  2026  ', 'я'.repeat(255), '😀'.repeat(255), 'ДП №12-1 (копия)']) {
      assert.equal(uploadNameError(ok), null, ok)
      assert.ok(uploadName(ok), `сервер: ${ok}`)
    }
    const bad = ['', '   ', 'a/b', 'a\\b', 'а\u0007б', 'a\nb', 'a\u2028b', '.', '..', 'я'.repeat(256), 'x\ud800']
    for (const b of bad) {
      assert.ok(uploadNameError(b), JSON.stringify(b))
      assert.equal(uploadName(b), null, `сервер: ${JSON.stringify(b)}`)
    }
    assert.equal(uploadNameError(''), 'Введите имя')
    assert.match(uploadNameError('a/b'), /«\/»/)
  })
})

describe('совпадение имени в окне — то же правило, что у сервера (nameKey, suggestName)', () => {
  it('ключ имени и свободное имя «… (2)»: окно и сервер дают одно и то же', () => {
    for (const n of ['Акт.pdf', '  АКТ.PDF ', 'Ёлка', 'Ёлка', 'e\u0301.pdf', 'é.pdf', '']) assert.equal(uploadNameKey(n), nameKey(n), JSON.stringify(n))
    const cases = [
      ['Акт.pdf', ['акт.PDF']],
      ['Акт.pdf', ['Акт.pdf', 'Акт (2).pdf', 'акт (3).PDF']],
      ['Пояснительная записка', ['пояснительная записка']],
      ['Схема.v1.2.dwg', ['схема.v1.2.dwg']],
      ['я'.repeat(255) + '.pdf', ['я'.repeat(255) + '.pdf']],
      ['Архив.tar.gz', ['архив.tar.gz', 'Архив (2).tar.gz']],
      ['Файл.pdf', []],
    ]
    for (const [name, taken] of cases) assert.equal(suggestUploadName(name, taken), suggestName(name, taken), name.slice(0, 40))
    assert.equal(suggestUploadName('Акт.pdf', ['акт.PDF']), 'Акт (2).pdf')
    assert.equal(suggestUploadName('Акт.pdf', ['Акт.pdf', 'Акт (2).pdf']), 'Акт (3).pdf')
    assert.ok([...suggestUploadName('я'.repeat(255) + '.pdf', ['я'.repeat(255) + '.pdf'])].length <= 255, 'не длиннее предела имени')
  })
})

describe('черновая цепочка и строка пути', () => {
  it('звено добавляется после проверки имени, не больше пяти; «✕» убирает последнее', () => {
    let chain = []
    chain = addLink(chain, ' 2026 ')
    chain = addLink(chain, 'a/b')
    assert.deepEqual(chain, ['2026'])
    for (let i = 0; i < 10; i++) chain = addLink(chain, `П${i}`)
    assert.equal(chain.length, UPLOAD_MAX_CHAIN)
    assert.deepEqual(dropLastLink(chain), chain.slice(0, -1))
    assert.deepEqual(dropLastLink([]), [])
  })
  it('путь — серверный путь папки и черновые звенья с меткой «новая»; без папки — пусто', () => {
    const folder = { nodeId: 'n', name: 'Договоры', path: 'Объект А / Договоры' }
    assert.deepEqual(pathSegments(folder, ['2026', 'Акты']), [
      { text: 'Объект А / Договоры', isNew: false }, { text: '2026', isNew: true }, { text: 'Акты', isNew: true },
    ])
    assert.equal(pathText(folder, ['2026']), 'Объект А / Договоры / 2026 (новая)')
    assert.deepEqual(pathSegments(null, ['x']), [])
  })
})

describe('ключ повтора и тексты', () => {
  it('один ключ на тело запроса: повтор — тот же, другое тело — новый', () => {
    let n = 0
    const newKey = () => `k${++n}`
    const body = { documentId: 'd', parentNodeId: 'p', newPath: ['a'], fileName: 'f', expectedSignalLink: null }
    const a = attemptKeyFor(null, body, newKey)
    assert.equal(attemptKeyFor(a, { ...body, idempotencyKey: 'чужой' }, newKey), a)
    const b = attemptKeyFor(a, { ...body, fileName: 'g' }, newKey)
    assert.notEqual(b.key, a.key)
    assert.notEqual(attemptKeyFor(b, { ...body, fileName: 'g', newPath: [] }, newKey).key, b.key)
    assert.notEqual(attemptKeyFor(null, body, newKey).key, a.key, 'после «Данные изменились» — новый ключ')
  })
  it('итог: привязан к договору ID N; противоречие — предупреждение; не привязан — своя фраза', () => {
    assert.deepEqual(uploadOutcome({ status: 'linked', contract: { displayId: 77 }, conflict: null }),
      { title: 'Файл загружен в Signal и привязан к договору ID 77', warning: null, linked: true, attention: false })
    assert.equal(uploadOutcome({ status: 'linked', contract: { displayId: 77 }, conflict: { reason: 'number_mismatch', text: 'номер в названии папки не совпал с номером договора' } }).warning,
      'Связь записана, но Signal видит противоречие: номер в названии папки не совпал с номером договора')
    assert.deepEqual(uploadOutcome({ status: 'uploaded_not_linked' }),
      { title: 'Файл загружен, но ссылка договора за это время изменилась — не привязан', warning: null, linked: false, attention: true })
    assert.deepEqual(uploadOutcome({ status: 'uploaded' }),
      { title: 'Файл загружен в Signal без привязки к договору — ссылка договора прежняя', warning: null, linked: false, attention: false })
    // отметка «Привязать» входит в тело — переключили, значит, новый ключ
    let n = 0
    const a = attemptKeyFor(null, { documentId: 'd', link: true }, () => `k${++n}`)
    assert.notEqual(attemptKeyFor(a, { documentId: 'd', link: false }, () => `k${++n}`).key, a.key)
  })
  it('отказ: шаг, повтор тем же ключом, «Проверить», перечитать при stale, свободное имя', () => {
    const err = (status, body) => new SignalApiError(status, body)
    const f1 = uploadFailure(err(503, { error: 'Signal временно недоступен — повторите позже', code: 'signal_unavailable', step: 'upload' }))
    assert.deepEqual([f1.retry, f1.stepText, f1.text], ['same', UPLOAD_STEP_TEXT.upload, 'Signal временно недоступен — повторите позже'])
    assert.deepEqual([uploadFailure(err(409, { code: 'upload_in_progress' })).retry, uploadFailure(err(409, { code: 'upload_in_progress' })).text], ['check', 'Загрузка ещё идёт'])
    assert.equal(uploadFailure(err(409, { code: 'stale' })).retry, 'reload')
    assert.equal(uploadFailure(err(0, { code: 'network' })).retry, 'check')
    assert.deepEqual([uploadFailure(err(503, { code: 'OSP_READONLY' })).retry, uploadFailure(err(503, { code: 'OSP_READONLY' })).text],
      ['same', 'Портал на обслуживании — повторите позже'])
    const taken = uploadFailure(err(409, { error: 'В папке Signal уже есть файл с таким именем — выберите другое', code: 'name_taken', step: 'check', suggestedName: 'Акт (2).pdf' }))
    assert.deepEqual([taken.retry, taken.suggestedName, taken.stepText], [null, 'Акт (2).pdf', 'Проверка'])
    assert.equal(uploadFailure(err(422, { code: 'name_invalid', step: 'check' })).retry, null)
    assert.equal(uploadFailure(err(409, { code: 'x', step: 'нет такого' })).stepText, null)
  })
})

describe('клиент /api/signal/requests/:id/upload', () => {
  const fakeFetch = (answers) => {
    const calls = []
    const fetchImpl = async (path, init) => {
      calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined })
      const a = answers.shift() || { status: 200, body: {} }
      return { ok: a.status < 400, status: a.status, json: async () => a.body }
    }
    return { calls, fetchImpl }
  }
  it('контекст, папки, файлы папки и загрузка — пути, параметры и тело; отказ несёт шаг и свободное имя', async () => {
    const f = fakeFetch([
      { status: 200, body: { contract: { id: 'c', displayId: 5 } } },
      { status: 200, body: { items: [], next: null } },
      { status: 200, body: { items: [{ name: 'Акт.pdf', ext: 'pdf' }], more: false } },
      { status: 409, body: { error: 'занято', code: 'name_taken', step: 'check', suggestedName: 'Акт (2).pdf' } },
    ])
    const c = createSignalClient({ fetchImpl: f.fetchImpl })
    assert.equal((await c.upload.context('r/1')).contract.displayId, 5)
    await c.upload.folders('r1', { parentId: 'p1', after: 'x y' })
    await c.upload.files('r1', { parent: 'p 1' })
    const body = { documentId: 'd', parentNodeId: 'p', newPath: [], fileName: 'Акт.pdf', idempotencyKey: 'k', expectedSignalLink: null }
    await assert.rejects(() => c.upload.send('r1', body), (e) => e instanceof SignalApiError && e.code === 'name_taken' && e.step === 'check' && e.suggestedName === 'Акт (2).pdf')
    assert.deepEqual(f.calls.map((x) => `${x.method || 'GET'} ${x.path}`), [
      'GET /api/signal/requests/r%2F1/upload',
      'GET /api/signal/requests/r1/upload/folders?parentId=p1&after=x%20y',
      'GET /api/signal/requests/r1/upload/files?parent=p%201',
      'POST /api/signal/requests/r1/upload',
    ])
    assert.deepEqual(f.calls[3].body, body)
  })
})
