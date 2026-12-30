// Основной договор заявки на ДС для «ИИ-анализа» (миграция 20270433, решение владельца 30.12.2026) на настоящем приложении и PostgreSQL.
// Проверяем:
//   • найденный порталом и выбранный юристом договор попадает в состояние окна, в request.contractId, корпус и охват ключа — только
//     после запроса анализа; файлы чужих договоров ключу не выдаются;
//   • подходят несколько: без выбора анализ идёт без договора; выбор вне списка, невидимый и удалённый договор — contract_changed;
//   • своя запись реестра важнее; отзыв без вердикта закрывает доступ; смена договора меняет состав документов;
//   • конфликт комментария договор не меняет; без миграции 20270433 всё работает, как раньше.
// Правило поиска — tests/db/doc-check-main-contract-db.test.mjs. Без зависимостей сервера и PostgreSQL файл пропускается.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { docCheckAiDbSkip } from './lib/doc-check-ai-db.mjs'
import { startStand } from './lib/doc-check-ai-app.mjs'

describe('Основной договор для «ИИ-анализа»', { skip: docCheckAiDbSkip, timeout: 600000 }, () => {
  let stand
  let seed
  let S
  let U
  before(async () => { stand = await startStand(); ({ seed, S, U } = stand) })
  after(async () => { await stand?.stop() })

  // Заявка на ДС без записи реестра и договоры её контрагента, у каждого — файл.
  function scene(numbers, { docNumber = 'ДС 1', to = stand } = {}) {
    const cp = to.seed.counterparty({ name: `ООО ${randomUUID().slice(0, 8)}` })
    const request = to.seed.request({ type: 'ds', status: 'in_progress', object: to.S.obj, counterparty: cp, docNumber })
    to.seed.file({ owner: request, name: 'ДС.docx' })
    const contracts = numbers.map((number) => {
      const id = to.seed.contract({ type: 'dp', number, object: to.S.obj, counterparties: [cp], subject: `Работы ${number}` })
      return { id, file: to.seed.file({ owner: id, ownerType: 'contract', name: `Договор ${number}.pdf`, mime: 'application/pdf' }) }
    })
    return { cp, request, contracts }
  }
  const get = async (request, to = stand) => {
    const res = await to.portal('GET', `/requests/${request}`, to.U.lawyer)
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  const ask = (request, payload, user = U.lawyer, to = stand) => to.portal('POST', `/requests/${request}/job`, user, { payload })
  const finishJob = async (request) => {
    const job = (await get(request)).job.id
    assert.equal((await stand.claim(job, request)).statusCode, 200)
    assert.equal((await stand.finish(job)).statusCode, 201)
  }
  const exported = async (id, to = stand) => { to.app.docReviewData.clearCache(); return (await to.keyApi('GET', `/contracts/${id}`)).statusCode }
  const inIndex = async (id) => {
    stand.app.docReviewData.clearCache()
    const body = (await stand.keyApi('GET', '/index')).json()
    return body.contracts.some((c) => c.id === id)
  }

  it('единственный договор: виден в окне сразу, ключу — только после запроса анализа; отзыв закрывает', async () => {
    const { request, contracts: [only] } = scene(['14/26'])
    const before = await get(request)
    assert.deepEqual({ ...before.contract, options: before.contract.options.length }, { state: 'auto', source: 'auto', options: 1,
      selected: { id: only.id, displayId: before.contract.selected.displayId, number: '14/26', date: null, subject: 'Работы 14/26', files: 1 } })
    assert.equal(await exported(only.id), 404)
    assert.equal(await inIndex(only.id), false)
    assert.equal((await stand.pack(request)).request.contractId, null)

    const asked = await ask(request, {})
    assert.equal(asked.statusCode, 201, asked.body)
    const pack = await stand.pack(request)
    assert.equal(pack.request.contractId, only.id)
    assert.equal(await exported(only.id), 200)
    assert.equal(await inIndex(only.id), true)
    const queue = (await stand.keyApi('GET', '/analysis/queue')).json()
    assert.equal(JSON.stringify(queue).includes(pack.corpusHash), true, 'очередь и пакет считают один корпус')

    assert.equal((await stand.portal('DELETE', `/requests/${request}/job`, U.lawyer)).statusCode, 200)
    assert.equal(await exported(only.id), 404)
    assert.equal((await stand.pack(request)).request.contractId, null)
  })

  it('несколько договоров: выбирает юрист; анализ читает файлы выбранного, вердикт ссылается на них; смена договора видна', async () => {
    const { request, contracts: [first, second] } = scene(['14/26', '15/26'])
    const open = (await get(request)).contract
    assert.equal(open.state, 'several')
    assert.equal(open.selected, null)
    assert.deepEqual(open.options.map((c) => c.id), [first.id, second.id])

    const asked = await ask(request, { contractId: second.id })
    assert.equal(asked.statusCode, 201, asked.body)
    assert.deepEqual([asked.json().contract.selected.id, asked.json().contract.source], [second.id, 'lawyer'])
    assert.deepEqual([await exported(first.id), await exported(second.id)], [404, 200])
    const job = asked.json().job.id
    assert.equal((await stand.claim(job, request)).statusCode, 200)
    const foreign = await stand.finish(job, { documentIds: [first.file] })
    assert.equal(foreign.statusCode, 409, foreign.body)
    assert.equal((await stand.finish(job, { documentIds: [second.file] })).statusCode, 201)
    const done = await get(request)
    assert.equal(done.outdated, false)
    assert.deepEqual(done.result.files.map((f) => [f.id, f.source]), [[second.file, 'contract']])

    // Повтор без указания договора оставляет выбор юриста, с другим — меняет состав документов.
    assert.equal((await ask(request, {})).json().contract.selected.id, second.id)
    assert.equal((await stand.portal('DELETE', `/requests/${request}/job`, U.lawyer)).statusCode, 200)
    assert.equal(await exported(second.id), 200, 'вердикт есть — его документы остаются')
    assert.equal((await ask(request, { contractId: first.id })).statusCode, 201)
    assert.equal((await get(request)).outdated, true)
    assert.deepEqual([await exported(first.id), await exported(second.id)], [200, 404])
  })

  it('без выбора и «Без договора» — анализ идёт без договора; номер в ДС решает сам', async () => {
    const several = scene(['14/26', '15/26'])
    assert.equal((await ask(several.request, {})).statusCode, 201)
    assert.equal((await stand.pack(several.request)).request.contractId, null)

    const named = scene(['14/26', '15/26'], { docNumber: 'ДС №2 к договору 15/26' })
    assert.equal((await get(named.request)).contract.selected.id, named.contracts[1].id)
    assert.equal((await ask(named.request, {})).json().contract.source, 'auto')
    assert.equal((await stand.pack(named.request)).request.contractId, named.contracts[1].id)
    await finishJob(named.request)
    // Пока анализ без договора ждёт, окно не называет договор, которого в нём нет; после — снова тот, с которым пойдёт следующий.
    const without = await ask(named.request, { contractId: null })
    assert.equal(without.statusCode, 201, without.body)
    assert.deepEqual([without.json().contract.selected, without.json().contract.options.length], [null, 2])
    assert.equal((await stand.pack(named.request)).request.contractId, null)
    await finishJob(named.request)
    assert.equal((await get(named.request)).contract.selected.id, named.contracts[1].id)
  })

  it('чужой, удалённый и невидимый договор — contract_changed, заявка на анализ не создаётся; негодный ID — 400', async () => {
    const { request, contracts: [first, second], cp } = scene(['14/26', '15/26'])
    const elsewhere = seed.contract({ type: 'dp', number: '16/26', object: S.other, counterparties: [cp] })
    const other = scene(['17/26']).contracts[0].id
    stand.db.sql(`UPDATE public.contracts SET deleted_at = now() WHERE id = '${second.id}'`)
    for (const id of [elsewhere, other, second.id, randomUUID()]) {
      const res = await ask(request, { contractId: id })
      assert.equal(res.statusCode, 409, res.body)
      assert.equal(res.json().code, 'contract_changed')
    }
    assert.equal((await get(request)).job, null)
    assert.equal((await ask(request, { contractId: 'не id' })).statusCode, 400)
    assert.equal((await ask(request, { contractId: first.id }, U.scoped)).statusCode, 201)
    assert.equal((await ask(scene(['1/26', '2/26']).request, { contractId: first.id }, U.economist)).statusCode, 403)
  })

  it('конфликт комментария договор не меняет', async () => {
    const { request, contracts: [first] } = scene(['14/26', '15/26'])
    const res = await ask(request, { comment: 'Текст', commentVersion: 5, contractId: first.id })
    assert.equal(res.statusCode, 409, res.body)
    assert.equal(res.json().code, 'comment_conflict')
    assert.equal(stand.db.sql(`SELECT count(*) FROM osp_private.doc_check_main_contracts WHERE request_id = '${request}'`), '0')
  })

  it('своя запись реестра важнее выбранного договора: он уходит из выгрузки', async () => {
    const { request, contracts: [first, second], cp } = scene(['14/26', '15/26'])
    await ask(request, { contractId: first.id })
    const record = seed.contract({ type: 'ds_extra', number: '1', object: S.obj, counterparties: [cp], parent: second.id, request })
    assert.equal((await stand.pack(request)).request.contractId, record)
    assert.deepEqual([await exported(first.id), await exported(second.id)], [404, 200])
    const { contract } = await get(request)
    assert.deepEqual([contract.state, contract.source, contract.selected.id, contract.options], ['registry', 'registry', second.id, []])
  })

  it('заявка на ДП: договора в состоянии нет, и запрос анализа его не заводит', async () => {
    const cp = seed.counterparty({ name: 'ООО ДП' })
    const request = seed.request({ type: 'dp', status: 'in_progress', object: S.obj, counterparty: cp })
    seed.contract({ type: 'dp', number: '18/26', object: S.obj, counterparties: [cp] })
    assert.equal((await get(request)).contract, null)
    assert.equal((await ask(request, {})).statusCode, 201)
    assert.equal((await stand.pack(request)).request.contractId, null)
  })

  it('без миграции 20270433: договора в состоянии нет, заявка, отзыв и выгрузка работают', async () => {
    const old = await startStand({ mainContract: false })
    try {
      const { request, contracts: [only] } = scene(['14/26'], { to: old })
      assert.equal((await get(request, old)).contract, null)
      assert.equal((await ask(request, { contractId: only.id }, old.U.lawyer, old)).statusCode, 201)
      assert.equal((await old.pack(request)).request.contractId, null)
      assert.equal(await exported(only.id, old), 404)
      assert.equal((await old.portal('DELETE', `/requests/${request}/job`, old.U.lawyer)).statusCode, 200)
    } finally { await old.stop() }
  })
})
