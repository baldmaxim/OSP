// Имена и пути (layout.js): правила Windows проверяются на `path.win32` прямо в Linux — санитизация, зарезервированные имена,
// длина, хвостовые точки; папка заявки; назначение имён (одноимённые файлы, устойчивость, без учёта регистра, длинный путь).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  MAX_COMPONENT, MAX_FOLDER_SEGMENT, MAX_FULL_PATH, foldKey, NO_COUNTERPARTY, NO_OBJECT, SECTIONS, baseOfRel, dirOfRel, nameBudget, planNames, relToAbs,
  requestFolderSegments, requestTypeLabel, revisionName, sanitizeName, sectionOf, splitExt, withSuffix,
} from '../../clients/doc-sync/lib/layout.js'

const win = path.win32
const FORBIDDEN = /[<>:"/\\|?*]/
// Допустимо ли имя компонента в Windows: без запрещённых знаков, без хвостовых точек и пробелов, не зарезервировано, ≤ 255.
const validWindowsName = (name) => name.length > 0 && name.length <= 255 && !FORBIDDEN.test(name) && !/[\x00-\x1f]/.test(name) && !/[. ]$/.test(name)
  && !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i.test(name.split('.')[0].trimEnd())

describe('Санитизация имён (правила Windows, path.win32)', () => {
  it('запрещённые знаки и управляющие знаки заменяются, результат допустим для Windows', () => {
    const raw = 'Договор: №5 <проект> "v2" / копия \\ | вопрос? * \u0001\u001f.docx'
    const clean = sanitizeName(raw)
    assert.ok(validWindowsName(clean), clean)
    assert.equal(clean, 'Договор_ №5 _проект_ _v2_ _ копия _ _ вопрос_ _ __.docx')
    assert.equal(win.basename(win.join('D:\\root', clean)), clean, 'win32 не видит в имени разделителей')
  })

  it('точки и пробелы в конце убираются, пустое имя и «..» становятся «_»', () => {
    assert.equal(sanitizeName('отчёт.  '), 'отчёт')
    assert.equal(sanitizeName('отчёт. . '), 'отчёт')
    assert.equal(sanitizeName('  начало.txt'), 'начало.txt')
    assert.equal(sanitizeName('...'), '_')
    assert.equal(sanitizeName('..'), '_')
    assert.equal(sanitizeName(''), '_')
    assert.equal(sanitizeName(null), '_')
    assert.equal(sanitizeName('ООО «Тест».', { file: false }), 'ООО «Тест»')
  })

  it('зарезервированные имена обходятся — и голые, и с расширением, и в любом регистре', () => {
    for (const name of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'COM9', 'LPT1', 'LPT9', 'COM\u00b9', 'LPT\u00b3', 'COM0', 'LPT0', 'CONIN$', 'CONOUT$', 'conin$', 'COM\u00b2', 'LPT\u00b2']) {
      const clean = sanitizeName(name)
      assert.equal(clean, `_${name}`, name)
      assert.ok(validWindowsName(clean), clean)
    }
    assert.equal(sanitizeName('con.txt'), '_con.txt')
    assert.equal(sanitizeName('COM1.tar.gz'), '_COM1.tar.gz')
    assert.equal(sanitizeName('aux .txt'), '_aux .txt')
    assert.equal(sanitizeName('NUL', { file: false }), '_NUL')
    assert.equal(sanitizeName('CONSOLE.txt'), 'CONSOLE.txt', 'только точное совпадение основы')
    assert.equal(sanitizeName('COM10.txt'), 'COM10.txt')
    assert.equal(sanitizeName('LPT0.txt'), '_LPT0.txt')
    assert.equal(sanitizeName('CONOUT$.log'), '_CONOUT$.log')
    assert.equal(sanitizeName('CONIN$X'), 'CONIN$X')
  })

  it('знаки смены направления текста заменяются (подмена расширения)', () => {
    const clean = sanitizeName(`счёт${String.fromCharCode(0x202e)}fdp.exe`)
    assert.ok(!clean.includes(String.fromCharCode(0x202e)))
  })

  it('длина компонента — не больше 255 знаков, расширение сохраняется, пара суррогатов не рвётся', () => {
    const long = `${'а'.repeat(400)}.docx`
    const clean = sanitizeName(long)
    assert.equal(clean.length, 255)
    assert.ok(clean.endsWith('.docx'))
    assert.ok(validWindowsName(clean))
    const emoji = `${'😀'.repeat(200)}.pdf`
    const cut = sanitizeName(emoji)
    assert.ok(cut.length <= MAX_COMPONENT)
    assert.ok(!/[\ud800-\udbff]$/.test(cut.replace(/\.pdf$/, '')), 'суррогатная пара не разорвана')
    assert.equal(sanitizeName('к'.repeat(300), { file: false }).length, 255)
    // Обрезка по длине не оставляет точку в конце основы.
    const dotted = sanitizeName(`${'я'.repeat(249)}.......x.docx`)
    assert.ok(validWindowsName(dotted), dotted)
  })

  it('расширение — последний фрагмент без пробелов и не длиннее 16 знаков; у имени с точкой в начале его нет', () => {
    assert.deepEqual(splitExt('ДС № 3 к ДП 15-26.docx'), { stem: 'ДС № 3 к ДП 15-26', ext: '.docx' })
    assert.deepEqual(splitExt('Договор №5. Версия 2'), { stem: 'Договор №5. Версия 2', ext: '' })
    assert.deepEqual(splitExt('.gitignore'), { stem: '.gitignore', ext: '' })
    assert.deepEqual(splitExt('архив.tar.gz'), { stem: 'архив.tar', ext: '.gz' })
    assert.deepEqual(splitExt('имя.'), { stem: 'имя.', ext: '' })
  })

  it('приписка встаёт перед расширением и укладывается в 255 знаков', () => {
    assert.equal(withSuffix('Файл.docx', ' (ID 1a2b3c4d)'), 'Файл (ID 1a2b3c4d).docx')
    assert.equal(withSuffix('Файл', ' (ID 1a2b3c4d)'), 'Файл (ID 1a2b3c4d)')
    const long = withSuffix(`${'ф'.repeat(255 - 5)}.docx`, ' (ID 1a2b3c4d)')
    assert.equal(long.length, 255)
    assert.ok(long.endsWith(' (ID 1a2b3c4d).docx'))
  })

  it('имя в «9. Редакции»: «<имя> (до <дата>).<расширение>», дата по Москве', () => {
    assert.equal(revisionName('ДС № 3.docx', '2026-12-14T10:00:00.000Z'), 'ДС № 3 (до 14.12.2026).docx')
    assert.equal(revisionName('ДС № 3.docx', '2026-12-14T21:30:00.000Z'), 'ДС № 3 (до 15.12.2026).docx', '21:30 UTC — уже следующее число в Москве')
    assert.equal(revisionName('скан', '2026-01-02T00:00:00.000Z'), 'скан (до 02.01.2026)')
    assert.equal(revisionName('a:b?.pdf', '2026-12-14T10:00:00.000Z'), 'a_b_ (до 14.12.2026).pdf')
  })
})

describe('Папка заявки', () => {
  const request = (extra = {}) => ({
    number: 1051, type: 'ds', object: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'ЖК King & Sons', code: 'KS' },
    counterparty: { id: '4d3c2b1a-0f9e-4d8c-9b7a-6f5e4d3c2b1a', name: 'ООО «НордФасад»', inn: '7700000000' }, ...extra,
  })

  it('объект из таблицы, контрагент по наименованию, «ID <номер> — <ДП | ДС | Заключение ДП>»', () => {
    const folders = { '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d': '1. Кинг' }
    assert.deepEqual(requestFolderSegments(request(), folders), ['1. Кинг', 'ООО «НордФасад»', 'ID 1051 — ДС'])
    assert.equal(requestFolderSegments(request({ type: 'dp' }), folders)[2], 'ID 1051 — ДП')
    assert.equal(requestFolderSegments(request({ type: 'dp_conclusion', number: 7 }), folders)[2], 'ID 7 — Заключение ДП')
    assert.equal(requestTypeLabel('ds'), 'ДС')
  })

  it('объекта нет в таблице — папка по наименованию и предупреждение; нет объекта или контрагента — «Без объекта», «Без контрагента»', () => {
    const warnings = []
    const segs = requestFolderSegments(request(), {}, (event, fields) => warnings.push([event, fields]))
    assert.deepEqual(segs, ['ЖК King & Sons', 'ООО «НордФасад»', 'ID 1051 — ДС'])
    assert.deepEqual(warnings, [['object_folder_missing', { objectId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'ЖК King & Sons' }]])
    const bare = requestFolderSegments(request({ object: null, counterparty: null }), {}, () => assert.fail('нет объекта — нет и предупреждения'))
    assert.deepEqual(bare, [NO_OBJECT, NO_COUNTERPARTY, 'ID 1051 — ДС'])
  })

  it('имена папок проходят правила Windows; полный путь от корня получается через path.win32', () => {
    const segs = requestFolderSegments(request({ counterparty: { id: 'x', name: 'АО "Север:Юг" ...' } }), { '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d': '1. Кинг' })
    assert.ok(segs.every(validWindowsName), segs.join(' | '))
    assert.equal(relToAbs('D:\\!Все объекты\\8. Проверка документов', segs.join('/'), win), `D:\\!Все объекты\\8. Проверка документов\\1. Кинг\\АО _Север_Юг_\\ID 1051 — ДС`)
  })

  it('разделы: понятийное соглашение, прочие файлы заявки, вложения обсуждения', () => {
    assert.equal(sectionOf({ category: 'doc_check_concept_agreement' }), 'concept')
    assert.equal(sectionOf({ category: 'doc_check_chat' }), 'chat')
    assert.equal(sectionOf({ category: 'general' }), 'uploads')
    assert.equal(sectionOf({ category: 'что-то новое' }), 'uploads')
    assert.deepEqual(SECTIONS.chat, ['3. Обсуждение', 'Вложения'])
  })
})

describe('Папки объекта и контрагента: не длиннее 80 знаков', () => {
  it('длинное наименование контрагента и длинное имя папки объекта укорачиваются; путь остаётся рабочим', () => {
    const objectId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    const request = {
      number: 1051, type: 'ds', object: { id: objectId, name: 'ЖК' },
      counterparty: { id: 'x', name: `Общество с ограниченной ответственностью «${'Строительно-монтажное управление '.repeat(8)}»` },
    }
    const segs = requestFolderSegments(request, { [objectId]: `1. ${'К'.repeat(110)}` })
    assert.ok(segs[0].length <= MAX_FOLDER_SEGMENT && segs[1].length <= MAX_FOLDER_SEGMENT, segs.map((x) => x.length).join(','))
    assert.equal(MAX_FOLDER_SEGMENT, 80)
    assert.ok(segs.every(validWindowsName), segs.join(' | '))
    assert.ok(segs[0].startsWith('1. КК') && segs[1].startsWith('Общество с ограниченной'))
    // Папка заявки не укорачивается: «ID <номер> — <тип>» короткая.
    assert.equal(segs[2], 'ID 1051 — ДС')
    // Контрагент, оканчивающийся точкой после обрезки, не оставляет точку на конце.
    const dotted = requestFolderSegments({ ...request, counterparty: { id: 'x', name: `${'я'.repeat(79)}.. имя` } }, {})
    assert.ok(validWindowsName(dotted[1]), dotted[1])
  })
})

describe('Сравнение имён как в NTFS', () => {
  it('foldKey сводит к верхнему регистру (таблица NTFS): «σ» и «ς» — одно имя, «Файл.docx» и «ФАЙЛ.DOCX» — одно', () => {
    assert.equal(foldKey('σ'), foldKey('ς'), 'toLowerCase различил бы эти буквы')
    assert.equal(foldKey('Файл.docx'), foldKey('ФАЙЛ.DOCX'))
    const A = 'aaaaaaaa-0000-4000-8000-000000000001'
    const B = 'bbbbbbbb-0000-4000-8000-000000000002'
    const dir = 'Объект/Контрагент/ID 1/2. Загружаемые документы'
    const plan = planNames([
      { id: A, dir, base: 'οδοσ.docx', current: null, placedBase: null },
      { id: B, dir, base: 'οδος.docx', current: null, placedBase: null },
    ])
    assert.match(baseOfRel(plan.get(B).rel), /\(ID bbbbbbbb\)/, 'имена равны для NTFS — второй получает приписку')
  })
})

describe('Назначение имён: одноимённые файлы и устойчивость', () => {
  const dir = 'Объект/Контрагент/ID 1/2. Загружаемые документы'
  const item = (id, base, extra = {}) => ({ id, dir, base, current: null, placedBase: null, pinned: false, ...extra })
  const A = 'aaaaaaaa-0000-4000-8000-000000000001'
  const B = 'bbbbbbbb-0000-4000-8000-000000000002'
  const C = 'cccccccc-0000-4000-8000-000000000003'

  it('второй файл с тем же именем получает приписку « (ID <первые 8 знаков id>)» перед расширением', () => {
    const plan = planNames([item(A, 'Файл.docx'), item(B, 'Файл.docx')])
    assert.equal(plan.get(A).rel, `${dir}/Файл.docx`)
    assert.equal(plan.get(B).rel, `${dir}/Файл (ID bbbbbbbb).docx`)
  })

  it('без учёта регистра: «Файл.DOCX» и «файл.docx» — одно имя для NTFS', () => {
    const plan = planNames([item(A, 'Файл.DOCX'), item(B, 'файл.docx')])
    assert.equal(plan.get(B).rel, `${dir}/файл (ID bbbbbbbb).docx`)
  })

  it('совпала даже приписка — берётся полный ID, затем счётчик', () => {
    const same = 'dddddddd-1111-4000-8000-000000000001'
    const other = 'dddddddd-2222-4000-8000-000000000002'
    const third = 'dddddddd-3333-4000-8000-000000000003'
    const plan = planNames([item(same, 'Файл.docx'), item(other, 'Файл.docx'), item(third, 'Файл.docx')])
    assert.equal(plan.get(other).rel, `${dir}/Файл (ID dddddddd).docx`)
    assert.equal(plan.get(third).rel, `${dir}/Файл (ID ${third}).docx`)
    assert.equal(new Set([...plan.values()].map((p) => p.rel.toLowerCase())).size, 3)
  })

  it('уже размещённый файл не переименовывается из-за появления или исчезновения соседей', () => {
    // Был один файл — стоит под простым именем.
    const placedA = item(A, 'Файл.docx', { current: `${dir}/Файл.docx`, placedBase: 'Файл.docx' })
    // Появился сосед с тем же именем, причём в порядке списка он идёт РАНЬШЕ: A всё равно остаётся.
    const withNeighbour = planNames([item(C, 'Файл.docx'), placedA])
    assert.equal(withNeighbour.get(A).rel, `${dir}/Файл.docx`)
    assert.equal(withNeighbour.get(A).kept, true)
    assert.equal(withNeighbour.get(C).rel, `${dir}/Файл (ID cccccccc).docx`)
    // Сосед с припиской остаётся с припиской, когда прежний файл ушёл и простое имя освободилось.
    const placedC = item(C, 'Файл.docx', { current: `${dir}/Файл (ID cccccccc).docx`, placedBase: 'Файл.docx' })
    const afterGone = planNames([placedC])
    assert.equal(afterGone.get(C).rel, `${dir}/Файл (ID cccccccc).docx`)
    // А новый файл занимает освободившееся простое имя.
    assert.equal(planNames([placedC, item(B, 'Файл.docx')]).get(B).rel, `${dir}/Файл.docx`)
  })

  it('переименование на портале и другая папка — файл получает новое место; занятый и изменённый на ПК (pinned) остаётся', () => {
    const placed = item(A, 'Новое имя.docx', { current: `${dir}/Файл.docx`, placedBase: 'Файл.docx' })
    assert.equal(planNames([placed]).get(A).rel, `${dir}/Новое имя.docx`)
    const moved = item(A, 'Файл.docx', { current: 'Старая папка/ID 1/2. Загружаемые документы/Файл.docx', placedBase: 'Файл.docx' })
    assert.equal(planNames([moved]).get(A).rel, `${dir}/Файл.docx`)
    const pinned = item(A, 'Новое имя.docx', { current: `${dir}/Файл.docx`, placedBase: 'Файл.docx', pinned: true })
    const plan = planNames([pinned, item(B, 'Файл.docx')])
    assert.equal(plan.get(A).rel, `${dir}/Файл.docx`, 'pinned держит своё место')
    assert.equal(plan.get(B).rel, `${dir}/Файл (ID bbbbbbbb).docx`, 'а его имя для других занято')
  })

  it('одно имя в разных папках не конфликтует', () => {
    const plan = planNames([item(A, 'Файл.docx'), item(B, 'Файл.docx', { dir: 'Объект/Контрагент/ID 1/9. Редакции' })])
    assert.equal(plan.get(B).rel, 'Объект/Контрагент/ID 1/9. Редакции/Файл.docx')
  })
})

describe('Длинные пути', () => {
  it('имя укорачивается так, чтобы весь путь уложился в MAX_FULL_PATH; расширение и приписка сохраняются', () => {
    const root = 'D:\\!Все объекты\\8. Проверка документов'
    const dir = `1. Кинг/${'К'.repeat(60)}/ID 1051 — ДС/2. Загружаемые документы`
    const A = 'aaaaaaaa-0000-4000-8000-000000000001'
    const B = 'bbbbbbbb-0000-4000-8000-000000000002'
    const base = `${'длинное имя '.repeat(30).trim()}.docx`
    const plan = planNames([{ id: A, dir, base, current: null, placedBase: null }, { id: B, dir, base, current: null, placedBase: null }], { rootLength: root.length })
    for (const id of [A, B]) {
      const rel = plan.get(id).rel
      const full = win.join(root, ...rel.split('/'))
      assert.ok(full.length <= MAX_FULL_PATH, `${full.length}: ${full}`)
      assert.ok(rel.endsWith('.docx'))
      assert.ok(validWindowsName(baseOfRel(rel)))
    }
    assert.notEqual(plan.get(A).rel, plan.get(B).rel, 'после укорачивания имена всё равно различаются')
    assert.match(baseOfRel(plan.get(B).rel), /\(ID bbbbbbbb\)\.docx$/)
    assert.equal(dirOfRel(plan.get(A).rel), dir)
  })

  it('запас под приписки: MAX_FULL_PATH + самая длинная приписка « (с портала ДД.ММ.ГГГГ)» ≤ 259 (MAX_PATH − завершающий нуль)', () => {
    assert.ok(MAX_FULL_PATH + ' (с портала 14.12.2026)'.length <= 259)
    assert.equal(nameBudget(40, 'а/б'), MAX_FULL_PATH - 40 - 1 - 4)
  })

  it('когда папки сами съели запас, имя не короче минимума — граница важнее предела', () => {
    const dir = 'я'.repeat(200)
    const plan = planNames([{ id: 'a'.repeat(8), dir, base: `${'ф'.repeat(100)}.pdf`, current: null, placedBase: null }], { rootLength: 40 })
    const name = baseOfRel([...plan.values()][0].rel)
    assert.ok(name.length >= 24 && name.endsWith('.pdf'), name)
  })
})
