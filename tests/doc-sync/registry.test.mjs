// Раздел «5. Основания и согласования» (registry.js, ТЗ, п. 5.5, 5.6): собственная запись заявки и цепочка до основного договора,
// registry.allDs, общая запись в двух заявках (одна загрузка, две копии), обновление раздела при изменении записи в том же
// цикле, отвязанная запись уходит в «9. Редакции\Прежние связи с реестром», ничего не удаляется.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startFakeApi, uuid } from './lib/fake-api.mjs'
import { makeApplyEnv, storedFile, treeOf } from './lib/helpers.mjs'
import { createRegistryIndex } from '../../clients/doc-sync/lib/registry.js'
import { registryRecordFolderName } from '../../clients/doc-sync/lib/layout.js'

const folderOf = (n) => `ЖК Тестовый/ООО «Тест»/ID ${n} — ДС`
const SECTION = '5. Основания и согласования'
const OLD_LINKS = '9. Редакции/Прежние связи с реестром'
const idN = (n) => `a1b2c3d${n}-0000-4000-8000-00000000000${n}`
const ROOT_NAME = 'ДП № 15-26 от 10.12.2026 (ID 134)'
const CHILD_NAME = 'ДС № 3 от 10.12.2026 (ID 2168)'
const SIBLING_NAME = 'ДС № 4 от 10.12.2026 (ID 2169)'

describe('раздел «5. Основания и согласования»', () => {
  let api
  let env

  beforeEach(async () => {
    api = await startFakeApi()
    env = await makeApplyEnv(api)
  })
  afterEach(async () => {
    await api.close()
    env.cleanup()
  })

  const at = (rel) => path.join(env.root, ...rel.split('/'))
  const read = (rel) => fs.readFileSync(at(rel), 'utf8')
  const layoutOf = async (id) => (await env.buffer.readEntity('request', id)).layout
  const card = (n) => read(`${folderOf(n)}/0. Карточка заявки.md`)
  const sectionTree = (n) => treeOf(env.root).filter((p) => p.startsWith(`${folderOf(n)}/${SECTION}/`)).map((p) => p.slice(`${folderOf(n)}/${SECTION}/`.length))

  // Основной договор ДП 15-26 (ID 134), его ДС № 3 (ID 2168) и ДС № 4 (ID 2169): семья одного основного договора.
  const family = ({ rootFiles = [], childFiles = [], siblingFiles = [] } = {}) => {
    const root = api.addContract({ n: 134, type: 'dp', files: rootFiles })
    api.patchContract(root, (pkg) => { pkg.contract.number = '15-26' })
    const child = api.addContract({ n: 2168, type: 'ds_extra', parentId: root, rootId: root, files: childFiles })
    api.patchContract(child, (pkg) => { pkg.contract.number = '3' })
    const sibling = api.addContract({ n: 2169, type: 'ds_vor', parentId: root, rootId: root, files: siblingFiles })
    api.patchContract(sibling, (pkg) => { pkg.contract.number = '4' })
    return { root, child, sibling }
  }

  it('собственная запись заявки и цепочка parentId до основного договора: папки «<ДП | ДС> № <номер> от <дата> (ID …)», файлы записей и «0. Запись реестра.md»; ДС того же договора не показываются', async () => {
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор подряда.pdf', content: 'ТЕКСТ ДОГОВОРА' })
    const childFile = storedFile(api, { n: 2, id: idN(2), name: 'ДС № 3.docx', content: 'ТЕКСТ ДС' })
    const other = storedFile(api, { n: 3, id: idN(3), name: 'ДС № 4.docx', content: 'ДРУГОЙ ДС' })
    const { root, child } = family({ rootFiles: [rootFile], childFiles: [childFile], siblingFiles: [other] })
    api.patchContract(child, (pkg) => {
      pkg.appendices = [
        { id: uuid(0x91), parentId: null, number: null, sortOrder: 2, name: 'Вторая смета', approvedObject: false, approvedCounterparty: false, notes: null },
        { id: uuid(0x92), parentId: null, number: '1', sortOrder: 1, name: 'ПСДЦ', approvedObject: true, approvedCounterparty: false, notes: 'примечание\nк приложению' },
      ].sort((a, b) => a.sortOrder - b.sortOrder)
    })
    const request = api.addRequest({ n: 1051, contractId: child })
    api.patchContract(child, (pkg) => { pkg.contract.requestId = request })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.deepEqual(result.errors, [])
    assert.deepEqual(sectionTree(1051), [
      `${CHILD_NAME}/0. Запись реестра.md`, `${CHILD_NAME}/ДС № 3.docx`,
      `${ROOT_NAME}/0. Запись реестра.md`, `${ROOT_NAME}/Договор подряда.pdf`,
    ].sort())
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${CHILD_NAME}/ДС № 3.docx`), 'ТЕКСТ ДС')
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${ROOT_NAME}/Договор подряда.pdf`), 'ТЕКСТ ДОГОВОРА')
    assert.equal(api.downloads(other.id), 0, 'ДС без связи с заявкой по умолчанию не выгружается')
    const md = read(`${folderOf(1051)}/${SECTION}/${CHILD_NAME}/0. Запись реестра.md`)
    assert.match(md, /^# Запись реестра: ДС № 3 от 10\.12\.2026 \(ID 2168\)/)
    assert.match(md, /\| Ссылка на реестр \| https:\/\/tender\.su10\.ru\/contracts\/registry\?id=2168 \|/)
    assert.match(md, /\| Основной договор \| ID 134 \|/)
    assert.match(md, /1\. ПСДЦ \(№ 1; согласовано объектом\)\n {3}> примечание\n {3}> к приложению\n2\. Вторая смета/, 'приложения по порядку')
    assert.match(md, /\| a1b2c3d2-0000-4000-8000-000000000002 \| ДС № 3\.docx \| \d+ Б \| [0-9a-f]{64} \| на портале \|/)
    assert.match(card(1051), /- ДС № 3 от 10\.12\.2026 \(ID 2168\): https:\/\/tender\.su10\.ru\/contracts\/registry\?id=2168\n- ДП № 15-26 от 10\.12\.2026 \(ID 134\): https:\/\/tender\.su10\.ru\/contracts\/registry\?id=134/)
    assert.deepEqual(Object.keys((await layoutOf(request)).registry).sort(), [child, root].sort())
    // Повторный цикл ничего не меняет.
    api.resetCalls()
    assert.equal((await env.cycle()).outcome, 'not_modified')
    assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 0)
  })

  it('registry.allDs: показываются все записи с тем же rootId', async () => {
    env.config.registry = { allDs: true }
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'Д' })
    const other = storedFile(api, { n: 3, id: idN(3), name: 'Соседний ДС.docx', content: 'СОСЕДНИЙ' })
    const { child } = family({ rootFiles: [rootFile], siblingFiles: [other] })
    api.addRequest({ n: 1051, contractId: child })
    await env.cycle()
    assert.deepEqual(sectionTree(1051).filter((p) => p.endsWith('.md')).sort(), [
      `${CHILD_NAME}/0. Запись реестра.md`, `${ROOT_NAME}/0. Запись реестра.md`, `${SIBLING_NAME}/0. Запись реестра.md`,
    ].sort())
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${SIBLING_NAME}/Соседний ДС.docx`), 'СОСЕДНИЙ')
    assert.match(card(1051), /- ДС № 4 от 10\.12\.2026 \(ID 2169\)/)
  })

  it('настройка registry.allDs включена, пакеты не менялись (304): шаг 0 добавляет остальные ДС семьи; выключена — они уходят в «Прежние связи с реестром»', async () => {
    const other = storedFile(api, { n: 3, id: idN(3), name: 'Соседний ДС.docx', content: 'СОСЕДНИЙ' })
    const { child } = family({ siblingFiles: [other] })
    api.addRequest({ n: 1051, contractId: child })
    await env.cycle()
    assert.ok(!sectionTree(1051).some((p) => p.startsWith(SIBLING_NAME)))
    env.config.registry = { allDs: true }
    assert.equal((await env.cycle()).outcome, 'not_modified')
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${SIBLING_NAME}/Соседний ДС.docx`), 'СОСЕДНИЙ')
    env.config.registry = { allDs: false }
    assert.equal((await env.cycle()).outcome, 'not_modified')
    assert.ok(!sectionTree(1051).some((p) => p.startsWith(SIBLING_NAME)))
    assert.equal(read(`${folderOf(1051)}/${OLD_LINKS}/${SIBLING_NAME}/Соседний ДС.docx`), 'СОСЕДНИЙ', 'ничего не удалено')
    assert.equal(api.downloads(other.id), 1)
  })

  it('общая запись в двух заявках: файл скачан один раз, в каждой папке заявки — своя копия', async () => {
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ОБЩИЙ ДОГОВОР' })
    const { child, sibling } = family({ rootFiles: [rootFile] })
    api.addRequest({ n: 1051, contractId: child })
    api.addRequest({ n: 1052, contractId: sibling })
    await env.cycle()
    assert.equal(api.downloads(rootFile.id), 1, 'одна загрузка')
    const a = `${folderOf(1051)}/${SECTION}/${ROOT_NAME}/Договор.pdf`
    const b = `${folderOf(1052)}/${SECTION}/${ROOT_NAME}/Договор.pdf`
    assert.equal(read(a), 'ОБЩИЙ ДОГОВОР')
    assert.equal(read(b), 'ОБЩИЙ ДОГОВОР')
    assert.notEqual(fs.statSync(at(a)).ino, fs.statSync(at(b)).ino, 'две независимые копии')
    // Сотрудник правит одну копию: другая — по-прежнему цела, а изменённая не служит источником.
    fs.writeFileSync(at(a), 'ПРАВКА ЮРИСТА ОДНОЙ КОПИИ')
    await env.cycle()
    assert.equal(read(b), 'ОБЩИЙ ДОГОВОР')
    assert.equal(read(a), 'ПРАВКА ЮРИСТА ОДНОЙ КОПИИ')
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${ROOT_NAME}/Договор (с портала 14.12.2026).pdf`), 'ОБЩИЙ ДОГОВОР')
  })

  it('пакет записи изменился: раздел 5 обновляется во всех заявках, где она показана, в том же цикле; существующие файлы не качаются заново, новый файл — одна загрузка и копия', async () => {
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ДОГОВОР' })
    const { root, child, sibling } = family({ rootFiles: [rootFile] })
    api.addRequest({ n: 1051, contractId: child })
    api.addRequest({ n: 1052, contractId: sibling })
    await env.cycle()
    const added = storedFile(api, { n: 5, id: idN(5), name: 'Дополнение.pdf', content: 'ДОПОЛНЕНИЕ' })
    api.patchContract(root, (pkg) => { pkg.contract.number = '15-27'; pkg.contract.date = '2026-12-20'; pkg.files.push(added) })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(result.counts.changed, 1, 'изменился только пакет записи')
    const renamed = 'ДП № 15-27 от 20.12.2026 (ID 134)'
    for (const n of [1051, 1052]) {
      assert.equal(read(`${folderOf(n)}/${SECTION}/${renamed}/Договор.pdf`), 'ДОГОВОР', `заявка ${n}`)
      assert.equal(read(`${folderOf(n)}/${SECTION}/${renamed}/Дополнение.pdf`), 'ДОПОЛНЕНИЕ', `заявка ${n}`)
      assert.ok(!fs.existsSync(at(`${folderOf(n)}/${SECTION}/${ROOT_NAME}`)), 'прежняя папка записи перенесена по файлам и удалена')
      assert.match(read(`${folderOf(n)}/${SECTION}/${renamed}/0. Запись реестра.md`), /\| Номер \| 15-27 \|/)
    }
    assert.equal(api.downloads(rootFile.id), 1)
    assert.equal(api.downloads(added.id), 1, 'новый файл записи скачан один раз для двух заявок')
  })

  it('изменение связи заявки с реестром: карточка и раздел 5 обновлены без повторного скачивания; прежняя запись — в «9. Редакции\\Прежние связи с реестром», ничего не удалено', async () => {
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ДОГОВОР' })
    const childFile = storedFile(api, { n: 2, id: idN(2), name: 'ДС № 3.docx', content: 'ТЕКСТ ДС' })
    const { root, child } = family({ rootFiles: [rootFile], childFiles: [childFile] })
    const id = api.addRequest({ n: 1051, contractId: child })
    await env.cycle()
    assert.equal(api.downloads(rootFile.id) + api.downloads(childFile.id), 2)
    api.resetCalls()
    api.patchRequest(id, (pkg) => { pkg.request.contractId = root })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 0, 'загрузок нет')
    assert.deepEqual(sectionTree(1051), [`${ROOT_NAME}/0. Запись реестра.md`, `${ROOT_NAME}/Договор.pdf`].sort(), 'в разделе 5 осталась только основной договор')
    const archived = `${folderOf(1051)}/${OLD_LINKS}/${CHILD_NAME}`
    assert.equal(read(`${archived}/ДС № 3.docx`), 'ТЕКСТ ДС')
    assert.ok(fs.existsSync(at(`${archived}/0. Запись реестра.md`)), 'описание записи перенесено вместе с файлами')
    assert.ok(!card(1051).includes('ID 2168'), 'в карточке только связанная запись')
    assert.match(card(1051), /- ДП № 15-26 от 10\.12\.2026 \(ID 134\)/)
    assert.deepEqual(Object.keys((await layoutOf(id)).registry), [root])
    const kept = Object.values((await layoutOf(id)).files).filter((rec) => rec.unlinked)
    assert.deepEqual(kept.map((rec) => rec.path), [`${archived}/ДС № 3.docx`], 'запись файла отвязанной записи остаётся: путь в «Прежних связях», источник копии по SHA-256')
    assert.deepEqual((await layoutOf(id)).pendingTrees, [])
    // Повторная связь возвращает файл из архива связей на место, без скачивания и без дублей.
    api.resetCalls()
    api.patchRequest(id, (pkg) => { pkg.request.contractId = child })
    await env.cycle()
    assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 0)
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${CHILD_NAME}/ДС № 3.docx`), 'ТЕКСТ ДС')
    assert.ok(!fs.existsSync(at(`${archived}/ДС № 3.docx`)), 'файл вернулся из архива, а не скопирован')
    assert.deepEqual(treeOf(env.root).filter((p) => /\(ID [0-9a-f]{8}\)/.test(p)), [], 'приписок « (ID <8 знаков>)» нет')
  })

  it('файл исчез из записи реестра: он остаётся в «9. Редакции» заявки как «<имя> (до <дата>)»; запись без номера и даты — «№ б_н» (в Windows «/» нельзя) без « от …»', async () => {
    const keep = storedFile(api, { n: 1, id: idN(1), name: 'Остаётся.pdf', content: 'ОСТАЁТСЯ' })
    const gone = storedFile(api, { n: 2, id: idN(2), name: 'Удалён.pdf', content: 'УДАЛЁН' })
    const root = api.addContract({ n: 5, type: 'ds_vor', files: [keep, gone] })
    api.patchContract(root, (pkg) => { pkg.contract.number = null; pkg.contract.date = null })
    api.addRequest({ n: 1051, contractId: root })
    await env.cycle()
    const name = 'ДС № б_н (ID 5)'
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${name}/Удалён.pdf`), 'УДАЛЁН')
    api.patchContract(root, (pkg) => { pkg.files = [pkg.files[0]] })
    await env.cycle()
    assert.equal(read(`${folderOf(1051)}/9. Редакции/Удалён (до 14.12.2026).pdf`), 'УДАЛЁН')
    assert.ok(!fs.existsSync(at(`${folderOf(1051)}/${SECTION}/${name}/Удалён.pdf`)))
    const md = read(`${folderOf(1051)}/${SECTION}/${name}/0. Запись реестра.md`)
    assert.match(md, /^# Запись реестра: ДС № б\/н \(ID 5\)/, 'в тексте — «б/н»')
    assert.match(md, /\| 9\. Редакции\/Удалён \(до 14\.12\.2026\)\.pdf \| .* \| удалён на портале 14\.12\.2026 \|/)
    assert.match(card(1051), /- ДС № б\/н \(ID 5\): https:\/\/tender\.su10\.ru\/contracts\/registry\?id=5/)
    assert.ok(!/Удалён\.pdf/.test(card(1051).replace(/\| .*ID 5.*\n/g, '')), 'файл записи не попадает в перечень файлов заявки')
  })

  it('основной договор, названный порталом для ДС без своей записи: файлы — в разделе 5, карточка не выдаёт его за запись заявки', async () => {
    const { root } = family({ rootFiles: [storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ТЕКСТ ДОГОВОРА' })] })
    const request = api.addRequest({ n: 1051, type: 'ds', contractId: root })
    await env.cycle()
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${ROOT_NAME}/Договор.pdf`), 'ТЕКСТ ДОГОВОРА')
    assert.match(card(1051), /Запись реестра из заявки не создана\. Основной договор, к которому относится ДС:\n\n- ДП № 15-26/)
    // Договор сняли: из рабочей папки он уходит.
    api.patchRequest(request, (pkg) => { pkg.request.contractId = null })
    await env.cycle()
    assert.deepEqual(sectionTree(1051), [])
    assert.match(card(1051), /Запись реестра из заявки не создана\.\n/)
  })

  it('запись реестра появилась позже заявки: раздел 5 строится в том же цикле, когда пакет записи принят', async () => {
    const f = storedFile(api, { n: 1, id: idN(1), name: 'Приложение.pdf', content: 'ПРИЛОЖЕНИЕ' })
    const contractId = uuid(0x2000 + 2168)
    api.addRequest({ n: 1051, contractId })
    await env.cycle()
    assert.match(card(1051), /Запись реестра создана \(.*\); её пакет ещё не получен/)
    assert.deepEqual(sectionTree(1051), [])
    api.addContract({ n: 2168, files: [f] })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(read(`${folderOf(1051)}/${SECTION}/${CHILD_NAME.replace('№ 3', '№ 2168')}/Приложение.pdf`), 'ПРИЛОЖЕНИЕ')
    assert.match(card(1051), /- ДС № 2168 от 10\.12\.2026 \(ID 2168\)/)
  })

  it('смена объекта заявки переносит раздел 5 вместе со всей папкой; запись, сменившая имя при открытом файле, переносится на шаге 0 после закрытия', async () => {
    let busy = false
    env.cleanup()
    const real = fs.promises
    env = await makeApplyEnv(api, {
      fsp: { ...real, rename: async (from, to) => {
        if (busy && String(from).endsWith('Договор.pdf')) throw Object.assign(new Error('занят'), { code: 'EBUSY' })
        return real.rename(from, to)
      } },
    })
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ДОГОВОР' })
    const root = api.addContract({ n: 134, type: 'dp', files: [rootFile] })
    api.patchContract(root, (pkg) => { pkg.contract.number = '15-26' })
    api.addRequest({ n: 1051, contractId: root })
    await env.cycle()
    busy = true
    api.patchContract(root, (pkg) => { pkg.contract.number = '15-27' })
    const second = await env.cycle()
    assert.equal(second.outcome, 'complete')
    const oldDir = `${folderOf(1051)}/${SECTION}/${ROOT_NAME}`
    const newDir = `${folderOf(1051)}/${SECTION}/ДП № 15-27 от 10.12.2026 (ID 134)`
    assert.equal(read(`${oldDir}/Договор.pdf`), 'ДОГОВОР', 'открытый файл остался на месте')
    assert.ok(fs.existsSync(at(`${newDir}/0. Запись реестра.md`)))
    busy = false
    assert.equal((await env.cycle()).outcome, 'not_modified')
    assert.equal(read(`${newDir}/Договор.pdf`), 'ДОГОВОР')
    assert.ok(!fs.existsSync(at(oldDir)))
    assert.equal(api.downloads(rootFile.id), 1)
  })

  it('смена объекта заявки: раздел 5 переезжает вместе с папкой заявки, загрузок нет; запись и заявка изменились в одном цикле — результат тот же', async () => {
    const rootFile = storedFile(api, { n: 1, id: idN(1), name: 'Договор.pdf', content: 'ДОГОВОР' })
    const { root, child } = family({ rootFiles: [rootFile] })
    const id = api.addRequest({ n: 1051, contractId: child })
    await env.cycle()
    api.resetCalls()
    api.patchRequest(id, (pkg) => { pkg.request.object = { id: uuid(0x99), name: 'ЖК Новый', code: 'NW' } })
    api.patchContract(root, (pkg) => { pkg.contract.number = '15-27' })
    const result = await env.cycle()
    assert.equal(result.outcome, 'complete')
    assert.equal(result.counts.accepted, 2)
    const moved = 'ЖК Новый/ООО «Тест»/ID 1051 — ДС'
    assert.equal(read(`${moved}/${SECTION}/ДП № 15-27 от 10.12.2026 (ID 134)/Договор.pdf`), 'ДОГОВОР')
    assert.ok(fs.existsSync(at(`${moved}/${SECTION}/${CHILD_NAME}/0. Запись реестра.md`)))
    assert.ok(!fs.existsSync(at('ЖК Тестовый')), 'прежняя папка удалена целиком')
    assert.equal(api.calls.filter((c) => c.path.includes('/files/')).length, 0)
    assert.deepEqual(treeOf(env.root).filter((p) => p.includes('(ID 134)') && p.endsWith('.pdf')), [`${moved}/${SECTION}/ДП № 15-27 от 10.12.2026 (ID 134)/Договор.pdf`])
    assert.deepEqual((await layoutOf(id)).pendingTrees, [])
    assert.deepEqual((await layoutOf(id)).oldFolders, [])
  })

  it('имя папки записи и граф: подпись вида, «б/н», длинный номер укорачивается, хвост с датой и ID остаётся', () => {
    assert.equal(registryRecordFolderName({ type: 'dp', number: '15-26', date: '2026-12-10', displayId: 134 }), ROOT_NAME)
    assert.equal(registryRecordFolderName({ type: 'ds_vor', number: '4', date: '2026-12-10', displayId: 2169 }), SIBLING_NAME)
    assert.equal(registryRecordFolderName({ type: 'ds_extra', number: '', date: null, displayId: 7 }), 'ДС № б_н (ID 7)')
    assert.equal(registryRecordFolderName({ type: 'ds_extra', number: null, date: '2026-01-05', displayId: 7 }), 'ДС № б_н от 05.01.2026 (ID 7)')
    const long = registryRecordFolderName({ type: 'dp', number: 'Ж'.repeat(200), date: '2026-12-10', displayId: 99 })
    assert.ok(long.length <= 80 && long.endsWith(' от 10.12.2026 (ID 99)'), long)
    assert.equal(registryRecordFolderName({ type: 'dp', number: 'А/Б: 5?', date: '2026-12-10', displayId: 1 }), 'ДП № А_Б_ 5_ от 10.12.2026 (ID 1)')
  })

  it('граф записей: цепочка, семья, затронутые заявки (зависимые от записи и показывающие её сейчас), петли и неизвестные родители не зацикливают', () => {
    const index = createRegistryIndex()
    const pkg = (id, displayId, parentId = null, rootId = null) => ({ contract: { id, displayId, parentId, rootId } })
    index.setContract(pkg('r', 1))
    index.setContract(pkg('a', 2, 'r', 'r'))
    index.setContract(pkg('b', 3, 'a', 'r'))
    index.setContract(pkg('c', 4, 'r', 'r'))
    index.setRequestContract('req-b', 'b')
    index.setRequestContract('req-c', 'c')
    assert.deepEqual(index.chain('b'), ['b', 'a', 'r'])
    assert.deepEqual(index.shownFor('b', false), ['b', 'a', 'r'])
    assert.deepEqual(index.shownFor('b', true), ['b', 'a', 'r', 'c'])
    assert.deepEqual([...index.affectedRequests('a', false)].sort(), ['req-b'], 'запись a показана там, где она в цепочке')
    assert.deepEqual([...index.affectedRequests('r', false)].sort(), ['req-b', 'req-c'])
    assert.deepEqual([...index.affectedRequests('a', true)].sort(), ['req-b', 'req-c'], 'allDs: вся семья')
    index.setShown('req-c', ['c', 'a'])
    assert.ok(index.affectedRequests('a', false).has('req-c'), 'показывается сейчас — затронута')
    index.setContract(pkg('x', 9, 'y', 'r'))
    index.setContract(pkg('y', 10, 'x', 'r'))
    assert.deepEqual(index.chain('x'), ['x', 'y'], 'петля обрывается')
    assert.deepEqual(index.chain('нет'), ['нет'])
  })
})
