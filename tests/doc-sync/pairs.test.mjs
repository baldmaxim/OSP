// Пары «PDF → .md» (files[].md пакета): настоящий цикл программы против фальшивого API и настоящей папки архива.
// «.md» лежит рядом со своим PDF и называется «<имя PDF на диске>.md»; изменения на портале, занятые и изменённые на ПК файлы,
// обновление с программы 1.0.0 (она принимала пакет с md, но пару не качала) и очередь ИИ.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startFakeApi } from './lib/fake-api.mjs'
import { makeApplyEnv, storedFile, treeOf } from './lib/helpers.mjs'
import { AI_REASONS, aiReasons } from '../../clients/doc-sync/lib/ai.js'
import { MAX_FULL_PATH } from '../../clients/doc-sync/lib/layout.js'

const FOLDER = 'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС'
const UPLOADS = `${FOLDER}/2. Загружаемые документы`
const CONCEPT = `${FOLDER}/1. Понятийное соглашение`
const CHAT = `${FOLDER}/3. Обсуждение/Вложения`
const REVISIONS = `${FOLDER}/9. Редакции`
const idN = (n) => `a1b2c3d${n}-0000-4000-8000-00000000000${n}`

describe('пары «PDF → .md»: раскладка', () => {
  let api
  let env
  // Занятый в Windows файл: переименование отказывает, пока имя подходит под busy.
  let busy

  beforeEach(async () => {
    busy = null
    api = await startFakeApi()
    const fsp = {
      ...fs.promises,
      rename: async (from, to) => {
        if (busy && String(from).endsWith(busy)) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return fs.promises.rename(from, to)
      },
    }
    env = await makeApplyEnv(api, { fsp })
  })
  afterEach(async () => {
    await api.close()
    env.cleanup()
  })

  const at = (rel) => path.join(env.root, ...rel.split('/'))
  const read = (rel) => fs.readFileSync(at(rel), 'utf8')
  const layoutOf = async (requestId) => (await env.buffer.readEntity('request', requestId)).layout
  const card = () => read(`${FOLDER}/0. Карточка заявки.md`)
  const events = (name) => env.log.records.filter((r) => r.event === name)
  const documents = () => treeOf(env.root).filter((p) => /\/(1\. |2\. |3\. Обсуждение\/Вложения|9\. )/.test(p))
  const cycleOk = async () => {
    const result = await env.cycle()
    assert.equal(result.outcome === 'complete' || result.outcome === 'not_modified', true, JSON.stringify(result.errors))
    assert.deepEqual(result.errors, [])
    return result
  }

  // «.md» к файлу пакета: объект в «хранилище» и поле md, как его отдаёт сервер.
  function withMd(file, n, content = `текст ${n}`) {
    const text = storedFile(api, { n: 500 + n, name: `${file.name}.md`, content })
    file.md = { id: text.id, name: text.name, size: text.size, sha256: text.sha256, uploadedAt: text.uploadedAt, uploadedBy: { id: null, name: 'Бот распознавания' } }
    return file
  }
  const pdf = (n, name, { md, category, content = `%PDF ${n}`, id = idN(n) } = {}) => {
    const file = storedFile(api, { n, id, name, content, ...(category ? { category } : {}) })
    return md === null ? { ...file, md: null } : withMd(file, n, md)
  }

  it('пара лежит рядом с PDF в каждом из трёх разделов, карточка перечисляет .md под своим PDF, повторные циклы ничего не качают', async () => {
    const files = [
      pdf(1, 'Понятийное.pdf', { category: 'doc_check_concept_agreement' }),
      pdf(2, 'ДС № 3.pdf'),
      pdf(3, 'Скан.pdf', { category: 'doc_check_chat' }),
      pdf(4, 'Без текста.pdf', { md: null }),
    ]
    const id = api.addRequest({ n: 1051, files })
    await cycleOk()
    assert.deepEqual(documents(), [
      `${CONCEPT}/Понятийное.pdf`, `${CONCEPT}/Понятийное.pdf.md`,
      `${UPLOADS}/Без текста.pdf`, `${UPLOADS}/ДС № 3.pdf`, `${UPLOADS}/ДС № 3.pdf.md`,
      `${CHAT}/Скан.pdf`, `${CHAT}/Скан.pdf.md`,
    ])
    assert.equal(read(`${UPLOADS}/ДС № 3.pdf.md`), 'текст 2')
    const rec = (await layoutOf(id)).files[files[1].md.id]
    assert.deepEqual([rec.pairOf, rec.state, rec.path, rec.sha256], [files[1].id, 'ok', `${UPLOADS}/ДС № 3.pdf.md`, files[1].md.sha256])
    const rows = card().split('\n').filter((line) => line.startsWith('| ') && line.includes('ДС № 3'))
    assert.equal(rows.length, 2)
    assert.match(rows[1], new RegExp(`${files[1].md.id} \\| 2\\. Загружаемые документы/ДС № 3\\.pdf\\.md \\|.*на портале`))

    await cycleOk()
    api.patchRequest(id, (pkg) => { pkg.request.notes = 'правка' })
    await cycleOk()
    await env.restart()
    await cycleOk()
    for (const f of files.slice(0, 3)) assert.equal(api.downloads(f.md.id), 1, f.name)
    assert.equal(events('file_moved').length, 0)
  })

  it('одноимённые PDF: у каждого свой «.md» под его фактическим именем; удаление обоих — пары не меняются местами', async () => {
    // Пара второго PDF грузится раньше первого по дате: порядок пар не должен решать, чьё простое имя.
    const first = pdf(1, 'Акт.pdf', { md: 'текст первого' })
    const second = pdf(2, 'Акт.pdf', { md: 'текст второго' })
    second.md.uploadedAt = '2026-12-01T00:00:00.000Z'
    const id = api.addRequest({ n: 1051, files: [first, second] })
    await cycleOk()
    assert.equal(read(`${UPLOADS}/Акт.pdf.md`), 'текст первого')
    assert.equal(read(`${UPLOADS}/Акт (ID a1b2c3d2).pdf.md`), 'текст второго')

    api.patchRequest(id, (pkg) => { pkg.files = [] })
    await cycleOk()
    assert.deepEqual(documents(), [
      `${REVISIONS}/Акт (до 14.12.2026) (ID a1b2c3d2).pdf`,
      `${REVISIONS}/Акт (до 14.12.2026) (ID a1b2c3d2).pdf.md`,
      `${REVISIONS}/Акт (до 14.12.2026).pdf`,
      `${REVISIONS}/Акт (до 14.12.2026).pdf.md`,
    ])
    for (const rel of documents().filter((p) => p.endsWith('.md'))) {
      const own = read(rel.slice(0, -3))
      assert.equal(read(rel), own === '%PDF 1' ? 'текст первого' : 'текст второго', `${rel} лежит рядом со своим PDF`)
    }
    await cycleOk()
    await env.restart()
    await cycleOk()
    assert.equal(documents().length, 4)
  })

  it('посторонний файл на месте PDF — «.md» идёт за припиской PDF; посторонний на месте «.md» — приписка перед «.pdf»', async () => {
    // Заявка принята раньше: при самой первой выгрузке чужой файл на этом месте считается правкой сотрудника.
    const id = api.addRequest({ n: 1051 })
    await cycleOk()
    fs.writeFileSync(at(`${UPLOADS}/Смета.pdf`), 'чужой PDF')
    fs.writeFileSync(at(`${UPLOADS}/Счёт.pdf.md`), 'заметки сотрудника')
    api.patchRequest(id, (pkg) => { pkg.files = [pdf(1, 'Смета.pdf'), pdf(2, 'Счёт.pdf')] })
    await cycleOk()
    assert.equal(read(`${UPLOADS}/Смета (ID a1b2c3d1).pdf.md`), 'текст 1')
    assert.equal(fs.existsSync(at(`${UPLOADS}/Смета.pdf.md`)), false)
    assert.equal(read(`${UPLOADS}/Счёт.pdf.md`), 'заметки сотрудника')
    // Приписка — по ID самого «.md», перед «.pdf»: видно, что это текст к «Счёт.pdf».
    assert.equal(read(`${UPLOADS}/Счёт (ID 00000000).pdf.md`), 'текст 2')
    await cycleOk()
    assert.equal(events('file_moved').length, 0, 'имена с припиской устойчивы')
  })

  it('переименование PDF на портале переносит пару; занятый PDF оставляет «.md» рядом, после освобождения переезжают оба', async () => {
    const file = pdf(1, 'Старое.pdf')
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()
    busy = 'Старое.pdf'
    api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое.pdf' })
    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/Старое.pdf`, `${UPLOADS}/Старое.pdf.md`])
    busy = null
    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/Новое.pdf`, `${UPLOADS}/Новое.pdf.md`])
    assert.equal(api.downloads(file.md.id), 1)
    assert.equal((await layoutOf(id)).files[file.md.id].pendingMove, undefined)
  })

  it('занятый «.md»: PDF переехал, текст ждёт и догоняет на шаге 0', async () => {
    const file = pdf(1, 'Старое.pdf')
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()
    busy = 'Старое.pdf.md'
    api.patchRequest(id, (pkg) => { pkg.files[0].name = 'Новое.pdf' })
    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/Новое.pdf`, `${UPLOADS}/Старое.pdf.md`])
    assert.equal((await layoutOf(id)).files[file.md.id].pendingMove, true)
    busy = null
    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/Новое.pdf`, `${UPLOADS}/Новое.pdf.md`])
  })

  it('«.md», изменённый на ПК, при PDF с припиской ID не переносится и не отмечен «ожидает переноса»; удалённый — восстанавливается', async () => {
    const id = api.addRequest({ n: 1051 })
    await cycleOk()
    fs.writeFileSync(at(`${UPLOADS}/Смета.pdf`), 'чужой PDF')
    const file = pdf(1, 'Смета.pdf')
    api.patchRequest(id, (pkg) => { pkg.files = [file] })
    await cycleOk()
    const own = `${UPLOADS}/Смета (ID a1b2c3d1).pdf.md`
    fs.writeFileSync(at(own), 'правка сотрудника, длиннее оригинала')
    await cycleOk()
    api.patchRequest(id, (pkg) => { pkg.request.notes = 'правка' })
    await cycleOk()
    assert.equal(read(own), 'правка сотрудника, длиннее оригинала')
    assert.equal(read(`${UPLOADS}/Смета (ID a1b2c3d1) (с портала 14.12.2026).pdf.md`), 'текст 1')
    const rec = (await layoutOf(id)).files[file.md.id]
    assert.equal(rec.modifiedOnPc, true)
    assert.equal(rec.pendingMove, undefined)
    assert.doesNotMatch(card(), /ожидает переноса/)

    fs.rmSync(at(own))
    await cycleOk()
    assert.equal(read(own), 'текст 1', 'удалённый сотрудником восстановлен')
  })

  it('замена «.md» — прежний в «9. Редакции», удаление — тоже; удаление PDF уводит обоих, заменённый раньше остаётся под своим именем', async () => {
    const file = pdf(1, 'ДС.pdf', { md: 'первый текст' })
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()

    api.patchRequest(id, (pkg) => { withMd(pkg.files[0], 2, 'второй текст') })
    await cycleOk()
    assert.equal(read(`${UPLOADS}/ДС.pdf.md`), 'второй текст')
    assert.equal(read(`${REVISIONS}/ДС (до 14.12.2026).pdf.md`), 'первый текст')

    api.patchRequest(id, (pkg) => { pkg.files[0].md = null })
    await cycleOk()
    assert.deepEqual(documents().filter((p) => p.startsWith(UPLOADS)), [`${UPLOADS}/ДС.pdf`])
    assert.equal(documents().filter((p) => p.startsWith(REVISIONS)).length, 2)

    api.patchRequest(id, (pkg) => { withMd(pkg.files[0], 3, 'третий текст') })
    await cycleOk()
    env.clock.value = new Date('2026-12-20T09:00:00.000Z')
    api.patchRequest(id, (pkg) => { pkg.files = [] })
    await cycleOk()
    assert.equal(read(`${REVISIONS}/ДС (до 20.12.2026).pdf`), '%PDF 1')
    assert.equal(read(`${REVISIONS}/ДС (до 20.12.2026).pdf.md`), 'третий текст')
    assert.equal(read(`${REVISIONS}/ДС (до 14.12.2026).pdf.md`), 'первый текст', 'заменённый раньше не переименовывается вслед за PDF')
    assert.equal(documents().length, 4)
    await cycleOk()
    assert.equal(documents().length, 4)
  })

  it('PDF не получен (410) — «.md» ложится под его будущим именем; PDF появился — пара на месте', async () => {
    const file = pdf(1, 'ДС.pdf')
    api.setFileStatus(file.id, 410)
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/ДС.pdf.md`])
    api.setFileStatus(file.id, null)
    env.clock.value = new Date('2026-12-16T10:00:00.000Z')
    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/ДС.pdf`, `${UPLOADS}/ДС.pdf.md`])
    assert.equal((await layoutOf(id)).files[file.md.id].path, `${UPLOADS}/ДС.pdf.md`)
  })

  it('длинное имя: путь «.md» не длиннее предела, «.pdf.md» сохраняется', async () => {
    const file = pdf(1, `${'Very long document name '.repeat(9)}.pdf`)
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()
    const layout = await layoutOf(id)
    const source = layout.files[file.id].path
    const md = layout.files[file.md.id].path
    assert.ok(env.root.length + 1 + md.length <= MAX_FULL_PATH, `${env.root.length + 1 + md.length}`)
    assert.ok(md.endsWith('.pdf.md') && source.endsWith('.pdf'))
    assert.ok(source.startsWith(md.slice(0, -'.pdf.md'.length)), 'основа имени пары — начало основы PDF')
    assert.equal(read(md), 'текст 1')
    await cycleOk()
    assert.equal(events('file_moved').length, 0)
  })

  it('обновление с 1.0.0: пакет с md уже принят без пары, портал отвечает 304 — шаг 0 докачивает, второй цикл ничего не делает', async () => {
    const file = pdf(1, 'ДС.pdf')
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()
    // Как после 1.0.0: пакет с md в буфере, записи пары в раскладке нет и файла на диске нет.
    const layout = await layoutOf(id)
    delete layout.files[file.md.id]
    await env.buffer.updateLayout('request', id, layout, {})
    fs.rmSync(at(`${UPLOADS}/ДС.pdf.md`))
    await env.restart()

    const result = await cycleOk()
    assert.equal(result.outcome, 'not_modified')
    assert.equal(read(`${UPLOADS}/ДС.pdf.md`), 'текст 1')
    assert.equal(events('reconcile_start').at(-1)['pair-missing'], 1)
    const before = events('reconcile_start').length
    await cycleOk()
    assert.equal(events('reconcile_start').length, before, 'работы не осталось')
    assert.equal(api.downloads(file.md.id), 2)
  })

  it('возврат с 1.0.0: пара, уведённая ею в «9. Редакции», возвращается к своему PDF без скачивания', async () => {
    const file = pdf(1, 'ДС.pdf')
    const id = api.addRequest({ n: 1051, files: [file] })
    await cycleOk()
    // 1.0.0 не находит md.id среди файлов пакета: отмечает «удалён на портале» и переносит в «9. Редакции».
    const layout = await layoutOf(id)
    const moved = `${REVISIONS}/ДС.pdf (до 14.12.2026).md`
    fs.renameSync(at(`${UPLOADS}/ДС.pdf.md`), at(moved))
    Object.assign(layout.files[file.md.id], { goneAt: '2026-12-14T10:00:00.000Z', path: moved, base: 'ДС.pdf (до 14.12.2026).md' })
    await env.buffer.updateLayout('request', id, layout, {})
    await env.restart()

    await cycleOk()
    assert.deepEqual(documents(), [`${UPLOADS}/ДС.pdf`, `${UPLOADS}/ДС.pdf.md`])
    assert.equal((await layoutOf(id)).files[file.md.id].goneAt, null)
    assert.equal(api.downloads(file.md.id), 1)
  })

  it('очередь ИИ: появление, замена и удаление «.md» не дают ни одной причины при всех включённых', () => {
    const ai = { statuses: ['new'], triggers: [...AI_REASONS] }
    const file = pdf(1, 'ДС.pdf', { md: null })
    const plain = { request: { status: 'new' }, files: [file], messages: [], history: [] }
    const attached = { ...plain, files: [withMd({ ...file }, 1)] }
    const replaced = { ...plain, files: [withMd({ ...file }, 2)] }
    for (const [prev, next] of [[plain, attached], [attached, replaced], [replaced, plain]]) assert.deepEqual(aiReasons(prev, next, ai), [])
  })
})
