// Карточка заявки, переписка и история (render.js): поля по-русски, ссылки на портал, перечень файлов с состояниями,
// отметки «Нет на портале с…» и «Удалена на портале…», детерминированность и запись только при изменении содержимого.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { formatCalendarDate, formatDate, formatDateTime } from '../../clients/doc-sync/lib/util.js'
import {
  contractLink, fileRows, renderCard, renderCorrespondence, renderHistory, requestLink, stateText, writeIfChanged,
} from '../../clients/doc-sync/lib/render.js'
import { makeFile, makeRequest, uuid, makeContract } from './lib/fake-api.mjs'
import { makeDirs } from './lib/helpers.mjs'

const SHA = (c) => c.repeat(64)
const record = (extra = {}) => ({ name: 'Файл.docx', path: 'Объект/Контрагент/ID 1051 — ДС/2. Загружаемые документы/Файл.docx', size: 5, mtimeMs: 1, sha256: SHA('a'), declared: SHA('a'), state: 'ok', goneAt: null, ...extra })

describe('Даты по Москве', () => {
  it('ДД.ММ.ГГГГ и ДД.ММ.ГГГГ ЧЧ:ММ считаются со сдвигом +3 часа и не зависят от часового пояса ПК', () => {
    assert.equal(formatDate('2026-12-14T06:05:00.123Z'), '14.12.2026')
    assert.equal(formatDateTime('2026-12-14T06:05:00.123Z'), '14.12.2026 09:05')
    assert.equal(formatDate('2026-12-14T21:00:00.000Z'), '15.12.2026')
    assert.equal(formatDateTime('2026-12-31T21:30:00.000Z'), '01.01.2027 00:30')
    assert.equal(formatDate('не дата'), '')
    assert.equal(formatCalendarDate('2026-12-10'), '10.12.2026')
    assert.equal(formatCalendarDate('как есть'), 'как есть')
  })
})

describe('Карточка заявки', () => {
  const file = makeFile({ n: 1, name: 'ДС № 3 | проект.docx', content: 'abcde' })
  const build = (extra = {}, layoutFiles = {}) => {
    const pkg = makeRequest({ n: 1051, files: [file], contractId: uuid(0x2000 + 2168), notes: 'Первая строка\nВторая | строка', ...extra })
    const layout = { folder: 'ЖК Тестовый/ООО «Тест»/ID 1051 — ДС', files: layoutFiles }
    return { pkg, layout }
  }

  it('поля карточки по-русски, ссылка на заявку и на запись реестра, перечень файлов с ID, размером, SHA-256 и состоянием', () => {
    const { pkg, layout } = build({}, { [file.id]: record({ name: file.name, path: `ЖК Тестовый/ООО «Тест»/ID 1051 — ДС/2. Загружаемые документы/ДС № 3 _ проект.docx`, sha256: file.sha256, declared: file.sha256 }) })
    const contract = makeContract({ n: 2168, id: uuid(0x2000 + 2168), requestId: pkg.request.id, type: 'ds_extra' })
    const text = renderCard({ pkg, layout, contract })
    assert.match(text, /^# Заявка ID 1051 — ДС\n/)
    assert.ok(text.includes(`| Ссылка на портал | ${requestLink(pkg.request.id)} |`))
    assert.ok(text.includes(`https://tender.su10.ru/doc-check-requests?request=${pkg.request.id}`))
    assert.ok(text.includes('https://tender.su10.ru/contracts/registry?id=2168'))
    assert.ok(text.includes(contractLink(2168)))
    assert.match(text, /\| Вид заявки \| Проверка дополнительного соглашения \|/)
    assert.match(text, /\| Этап \| Новые заявки \|/)
    assert.match(text, /\| Объект \| ЖК Тестовый \(код TS\) \|/)
    assert.match(text, /\| Контрагент \| ООО «Тест», ИНН 7700000000 \|/)
    assert.match(text, /\| Дата документа \| 10\.12\.2026 \|/)
    assert.match(text, /\| Создана \| 10\.12\.2026 10:\d\d \|/)
    assert.match(text, /- \[ \] Сверить реквизиты/)
    assert.match(text, /> Первая строка\n> Вторая \| строка/)
    assert.match(text, /- ДС № 2168 от 10\.12\.2026 \(ID 2168\): https:\/\/tender\.su10\.ru\/contracts\/registry\?id=2168/)
    assert.ok(text.includes(`| ${file.id} | 2. Загружаемые документы/ДС № 3 _ проект.docx | 5 Б | ${file.sha256} | на портале |`), text)
    assert.ok(!text.includes('Нет на портале'))
    assert.ok(!text.includes('Удалена на портале'))
  })

  it('«|» в именах и значениях экранируется, перевод строки в ячейке заменяется пробелом', () => {
    const { pkg, layout } = build({}, { [file.id]: record({ path: null, name: file.name, state: 'changed-in-storage' }) })
    const text = renderCard({ pkg, layout })
    assert.ok(text.includes('ДС № 3 \\| проект.docx'), 'имя с «|» в таблице экранировано')
  })

  it('«Нет на портале с <дата>» ставится при исчезновении ID и снимается без него; «Удалена на портале <дата>» — по deletedAt заявки', () => {
    const { pkg, layout } = build()
    assert.ok(renderCard({ pkg, layout, missingSince: '2026-12-14T10:00:00.000Z' }).includes('- **Нет на портале с 14.12.2026**'))
    assert.ok(!renderCard({ pkg, layout, missingSince: null }).includes('Нет на портале'))
    const deleted = build({ deletedAt: '2026-12-12T08:00:00.000Z' })
    const withMark = renderCard(deleted)
    assert.ok(withMark.includes('- **Удалена на портале 12.12.2026**'))
    assert.ok(withMark.includes('| Удалена | 12.12.2026 11:00 |'))
    const restored = build({ deletedAt: null })
    assert.ok(!renderCard(restored).includes('Удалена на портале'), 'при восстановлении отметка снимается')
    assert.ok(renderCard(build({ archivedAt: '2026-12-13T08:00:00.000Z' })).includes('- **В архиве с 13.12.2026**'))
  })

  it('состояния файлов: на портале, удалён на портале, изменён на ПК, изменён в хранилище, нет в хранилище, отпечаток не совпал, ожидает переноса', () => {
    const row = (rec, gone = null) => ({ rec, gone })
    assert.equal(stateText(row(record())), 'на портале')
    assert.equal(stateText(row(record({ goneAt: '2026-12-14T10:00:00.000Z' }), '2026-12-14T10:00:00.000Z')), 'удалён на портале 14.12.2026')
    assert.equal(stateText(row(record({ modifiedOnPc: true }))), 'на портале; изменён на ПК')
    assert.equal(stateText(row(record({ state: 'changed-in-storage', path: null }))), 'изменён в хранилище')
    assert.equal(stateText(row(record({ state: 'missing-in-storage', path: null }))), 'нет в хранилище')
    assert.equal(stateText(row(record({ state: 'hash-mismatch', declared: SHA('b'), sha256: SHA('c') }))), `отпечаток не совпал с заявленным (заявлен ${SHA('b')}, получен ${SHA('c')})`)
    assert.equal(stateText(row(record({ pendingMove: true }))), 'на портале; ожидает переноса')
    assert.equal(stateText(row(record({ modifiedOnPc: true, pendingMove: true }))), 'на портале; изменён на ПК; ожидает переноса')
    assert.equal(stateText(row(record({ goneAt: '2026-12-14T10:00:00.000Z', state: 'missing-in-storage', path: null }), '2026-12-14T10:00:00.000Z')), 'удалён на портале 14.12.2026; нет в хранилище')
    assert.equal(stateText(row(null)), 'ещё не скачан')
  })

  it('перечень файлов: сначала файлы пакета в его порядке, затем исчезнувшие по дате ухода и ID', () => {
    const a = makeFile({ n: 1, content: 'a' })
    const b = makeFile({ n: 2, content: 'b' })
    const pkg = makeRequest({ n: 1, files: [a, b] })
    const layout = {
      folder: 'x',
      files: {
        [a.id]: record(),
        [b.id]: record(),
        'ffffffff-0000-4000-8000-000000000002': record({ name: 'Старый 2.docx', goneAt: '2026-12-14T10:00:00.000Z' }),
        'ffffffff-0000-4000-8000-000000000001': record({ name: 'Старый 1.docx', goneAt: '2026-12-14T10:00:00.000Z' }),
        'ffffffff-0000-4000-8000-000000000000': record({ name: 'Старейший.docx', goneAt: '2026-12-13T10:00:00.000Z' }),
      },
    }
    assert.deepEqual(fileRows(pkg, layout).map((r) => r.name), [a.name, b.name, 'Старейший.docx', 'Старый 1.docx', 'Старый 2.docx'])
  })

  it('детерминированность: два вызова с одним входом дают байт в байт один текст; в тексте нет времени формирования', () => {
    const { pkg, layout } = build({}, { [file.id]: record() })
    const first = renderCard({ pkg, layout, missingSince: null })
    const second = renderCard({ pkg: structuredClone(pkg), layout: structuredClone(layout), missingSince: null })
    assert.equal(first, second)
    assert.ok(first.endsWith('\n') && !first.endsWith('\n\n'))
    assert.equal(renderCorrespondence({ pkg, layout }), renderCorrespondence({ pkg: structuredClone(pkg), layout: structuredClone(layout) }))
    assert.equal(renderHistory({ pkg }), renderHistory({ pkg: structuredClone(pkg) }))
  })
})

describe('Переписка и история', () => {
  it('сообщения: время по Москве, автор, текст как есть, вложения с локальным именем и ID', () => {
    const a = makeFile({ n: 1, name: 'скрин.png', content: 'x', category: 'doc_check_chat' })
    const pkg = makeRequest({ n: 1051, files: [a], messages: [{ id: uuid(0x7001), at: '2026-12-11T08:00:00.000Z', author: { id: uuid(1), name: 'Юрист ОСП' }, text: 'Замечания во вложении', fileIds: [a.id] }] })
    const layout = { folder: 'x', files: { [a.id]: record({ path: 'x/3. Обсуждение/Вложения/скрин (ID 00000000).png' }) } }
    const text = renderCorrespondence({ pkg, layout })
    assert.match(text, /^# Переписка по заявке ID 1051\n/)
    assert.match(text, /Сообщений: 1\./)
    assert.match(text, /## 11\.12\.2026 11:00 — Юрист ОСП\n\nЗамечания во вложении\n/)
    assert.ok(text.includes(`- Вложения/скрин (ID 00000000).png (ID ${a.id})`))
    assert.match(renderCorrespondence({ pkg: makeRequest({ n: 5 }), layout: { files: {} } }), /Сообщений нет\./)
  })

  it('история: время, кто (имя и роль), описание события', () => {
    const pkg = makeRequest({ n: 1051 })
    pkg.history = [{ id: uuid(1), at: '2026-12-11T07:40:10.250Z', actor: { name: 'Юрист ОСП', role: 'lawyer' }, event: 'status_changed', field: 'status', old: 'new', new: 'in_progress', description: 'Статус: Новые заявки → В работе' }]
    const text = renderHistory({ pkg })
    assert.match(text, /^# История изменений заявки ID 1051\n/)
    assert.ok(text.includes('- 11.12.2026 10:40 — Юрист ОСП (Юрист ОСП): Статус: Новые заявки → В работе'))
    for (const [code, label] of [['admin', 'Администратор'], ['engineer', 'Инженер ОСП'], ['economist', 'Экономист ОСП'], ['construction_manager', 'Руководитель строительства'], ['contractor', 'Подрядчик']]) {
      pkg.history = [{ ...pkg.history[0], actor: { name: 'Имя', role: code } }]
      assert.ok(renderHistory({ pkg }).includes(`Имя (${label})`), code)
    }
    pkg.history = [{ ...pkg.history[0], actor: { name: 'Имя', role: 'новая_роль' } }]
    assert.ok(renderHistory({ pkg }).includes('Имя (новая_роль)'), 'неизвестный код — как есть')
    pkg.history = []
    assert.match(renderHistory({ pkg }), /Записей нет\./)
  })
})

describe('Запись файлов, которыми владеет программа', () => {
  let dirs
  beforeEach(() => { dirs = makeDirs() })
  afterEach(() => dirs.cleanup())

  it('без изменений содержимого файл не перезаписывается — время изменения прежнее; изменилось — перезаписан; правка сотрудника затирается', async () => {
    const file = path.join(dirs.root, 'папка', '0. Карточка заявки.md')
    const tempDir = path.join(dirs.root, '.sync')
    assert.equal(await writeIfChanged({ file, text: 'один\n', tempDir }), true)
    const past = new Date('2026-01-01T00:00:00Z')
    fs.utimesSync(file, past, past)
    const before = fs.statSync(file)
    assert.equal(await writeIfChanged({ file, text: 'один\n', tempDir }), false)
    const after = fs.statSync(file)
    assert.equal(after.mtimeMs, before.mtimeMs)
    assert.equal(after.ino, before.ino, 'тот же файл, а не пересозданный')
    assert.equal(await writeIfChanged({ file, text: 'два\n', tempDir }), true)
    assert.equal(fs.readFileSync(file, 'utf8'), 'два\n')
    fs.writeFileSync(file, 'сотрудник дописал\n')
    assert.equal(await writeIfChanged({ file, text: 'два\n', tempDir }), true, 'файл принадлежит программе: правка сотрудника перезаписывается')
    assert.equal(fs.readFileSync(file, 'utf8'), 'два\n')
  })

  it('файл занят (EBUSY, EPERM): переименование повторяется, затем результат «busy» без исключения; временный файл убран, прежнее содержимое цело', async () => {
    const file = path.join(dirs.root, 'папка', '0. Карточка заявки.md')
    const tempDir = path.join(dirs.root, '.sync')
    await writeIfChanged({ file, text: 'один\n', tempDir })
    const real = fs.promises
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      let renames = 0
      const fsp = { ...real, rename: async (from, to) => { if (to === file) { renames++; throw Object.assign(new Error('занят'), { code }) } return real.rename(from, to) } }
      const pauses = []
      assert.equal(await writeIfChanged({ file, text: 'два\n', tempDir, fsp, pause: async (ms) => { pauses.push(ms) } }), 'busy', code)
      assert.equal(renames, 5, 'повторов столько же, сколько при записи буфера')
      assert.equal(pauses.length, 4)
    }
    assert.equal(fs.readFileSync(file, 'utf8'), 'один\n')
    assert.deepEqual(fs.readdirSync(tempDir), [])
    // Занят на время одной попытки — запись удаётся со второго раза.
    let once = true
    const flaky = { ...real, rename: async (from, to) => { if (to === file && once) { once = false; throw Object.assign(new Error('занят'), { code: 'EPERM' }) } return real.rename(from, to) } }
    assert.equal(await writeIfChanged({ file, text: 'три\n', tempDir, fsp: flaky, pause: async () => {} }), true)
    assert.equal(fs.readFileSync(file, 'utf8'), 'три\n')
    // Другая ошибка — по-прежнему исключение.
    const broken = { ...real, rename: async () => { throw Object.assign(new Error('диск'), { code: 'EIO' }) } }
    await assert.rejects(writeIfChanged({ file, text: 'четыре\n', tempDir, fsp: broken }), /диск/)
  })

  it('временного мусора в папке заявки не остаётся: временный файл — в .sync и после записи пуст', async () => {
    const file = path.join(dirs.root, 'папка', 'Переписка.md')
    const tempDir = path.join(dirs.root, '.sync')
    await writeIfChanged({ file, text: 'текст\n', tempDir })
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['Переписка.md'])
    assert.deepEqual(fs.readdirSync(tempDir), [])
  })
})
