// «Скачать все документы» «Тендерного пакета» подрядчика: план архива (pages/contractor-tender/model/packageArchive.js) и сборка ZIP —
// раскладка по папкам блоков, шаблон договора в «Документах», имя и размер, записи без ключа файла со своим способом получить байты.
// Без браузера и сервера; кнопка на экране — contractor-tender-screen.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZipNs from 'pizzip'
import {
  planPackageArchive, packageArchiveName, buildTenderArchive, FAILED_LIST_NAME, PACKAGE_FAILED_HINT,
} from '../../src/pages/contractor-tender/model/packageArchive.js'
import { ARCHIVE_NAME_MAX, ENTRY_PATH_MAX } from '../../src/utils/tenderFilesArchive.js'

const PizZip = typeof PizZipNs === 'function' ? PizZipNs : PizZipNs.default
const bytesOf = (text) => new TextEncoder().encode(text)
const textOf = (zip, path) => new TextDecoder().decode(zip.file(path).asUint8Array())

let seq = 0
function doc(fileName, size = 10) {
  seq++
  return { id: `d${seq}`, file_name: fileName, s3_key: `tenders/t1/${seq}-${fileName}`, size_bytes: size, created_at: '2026-10-20T10:00:00Z' }
}
const template = (fileName = 'Шаблон договора подряда.docx') => ({ id: 'contract-template', file_name: fileName, size_bytes: 1000, contractTemplate: true })

describe('Скачать все документы пакета: план архива', () => {
  it('папки «ВОР», «Рабочая документация», «Документы»; шаблон — в «Документах»; размер — сумма известных', () => {
    const { entries, totalBytes } = planPackageArchive({
      vor: [doc('ВОР кровля.xlsx', 100)],
      rd: [doc('АР лист 1.pdf', 200), doc('АР: лист 2.pdf', 300)],
      docs: [doc('ТЗ.pdf', 400), template()],
    })
    assert.deepEqual(entries.map((e) => e.path), [
      'ВОР/ВОР кровля.xlsx',
      'Рабочая документация/АР лист 1.pdf',
      'Рабочая документация/АР лист 2.pdf',
      'Документы/ТЗ.pdf',
      'Документы/Шаблон договора подряда.docx',
    ])
    assert.equal(totalBytes, 2000)
    assert.deepEqual(entries.map((e) => e.section), ['ВОР', 'Рабочая документация', 'Рабочая документация', 'Документы', 'Документы'])
    assert.deepEqual(planPackageArchive({ vor: [], rd: [], docs: [] }), { entries: [], totalBytes: 0 })
    assert.deepEqual(planPackageArchive(null), { entries: [], totalBytes: 0 })
  })

  it('два шаблона с одним именем не затирают друг друга; длинный путь — в пределах, расширение целое', () => {
    const long = `${'Очень длинное имя листа рабочей документации '.repeat(5)}.pdf`
    const { entries } = planPackageArchive({ rd: [doc(long)], docs: [template('Договор.docx'), doc('договор.docx')] })
    assert.ok(entries[0].path.length <= ENTRY_PATH_MAX && entries[0].path.endsWith('….pdf'), entries[0].path)
    assert.deepEqual(entries.slice(1).map((e) => e.path), ['Документы/Договор.docx', 'Документы/договор (2).docx'])
  })

  it('имя архива — из номера и работ экрана, хвост не обрезается; без тендера — «Тендер — тендерный пакет»', () => {
    assert.equal(packageArchiveName({ public_tender_number: 125, work_description: 'Монолитные работы' }), '125 Монолитные работы — тендерный пакет')
    assert.equal(packageArchiveName(null), 'Тендер — тендерный пакет')
    const name = packageArchiveName({ public_tender_number: 7, work_description: 'Устройство фасада '.repeat(20) })
    assert.ok(name.length <= ARCHIVE_NAME_MAX && name.endsWith(' — тендерный пакет'), name)
  })

  it('без ключа файла: учётке с регистрации — по id, шаблону — маршрутом; в архиве всё, по своим папкам', async () => {
    const asked = []
    const { entries } = planPackageArchive(
      { vor: [{ id: 'pos-1', file_name: 'Кровля.xlsx', viaServer: true }], rd: [], docs: [doc('ТЗ.pdf'), template()] },
      { fetchVor: async (id) => { asked.push(`vor:${id}`); return bytesOf('ведомость') }, fetchTemplate: async () => { asked.push('template'); return bytesOf('шаблон') } },
    )
    assert.deepEqual(entries.map((e) => e.s3Key !== null), [false, true, false])
    const { bytes, added, failed } = await buildTenderArchive(entries, async (entry) => { asked.push(`key:${entry.fileName}`); return bytesOf('тз') },
      { failedHint: PACKAGE_FAILED_HINT, retryDelayMs: 0 })
    assert.equal(added, 3)
    assert.deepEqual(failed, [])
    assert.deepEqual(asked.sort(), ['key:ТЗ.pdf', 'template', 'vor:pos-1'])
    const zip = new PizZip(bytes)
    assert.equal(textOf(zip, 'ВОР/Кровля.xlsx'), 'ведомость')
    assert.equal(textOf(zip, 'Документы/Шаблон договора подряда.docx'), 'шаблон')
    assert.equal(textOf(zip, 'Документы/ТЗ.pdf'), 'тз')
    assert.equal(zip.file(FAILED_LIST_NAME), null)
  })

  it('настоящее имя из ответа сервера: .xls и .xlsm не становятся .xlsx; совпадения — «(2)», без затирания', async () => {
    const rows = [{ id: 'a', file_name: 'Кровля.xlsx', viaServer: true }, { id: 'b', file_name: 'Фасад.xlsx', viaServer: true },
      { id: 'c', file_name: 'Стены.xlsx', viaServer: true }, { id: 'd', file_name: 'Стены 2.xlsx', viaServer: true }]
    const real = { a: 'Кровля.xls', b: 'Фасад.xlsm', c: 'Стены: этап 1/2.xls', d: "стены этап 1 2.xls" }
    const { entries } = planPackageArchive({ vor: rows }, { fetchVor: async (id) => ({ bytes: bytesOf(id), name: real[id] }) })
    const seen = []
    const { bytes, failed } = await buildTenderArchive(entries, async () => { throw new Error('по ключу не качаем') },
      { concurrency: 1, transform: (entry) => { seen.push(entry.path); return null } })
    assert.deepEqual(failed, [])
    const zip = new PizZip(bytes)
    assert.deepEqual(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name),
      ['ВОР/Кровля.xls', 'ВОР/Фасад.xlsm', 'ВОР/Стены этап 1 2.xls', 'ВОР/стены этап 1 2 (2).xls'])
    assert.equal(textOf(zip, 'ВОР/стены этап 1 2 (2).xls'), 'd')
    assert.deepEqual(seen, ['ВОР/Кровля.xls', 'ВОР/Фасад.xlsm', 'ВОР/Стены этап 1 2.xls', 'ВОР/стены этап 1 2 (2).xls'], 'замена файла видит настоящее имя')
  })

  it('шаблон с ключом (просмотр администратором) идёт по ключу; непрочитанный — в «Не скачано.txt»', async () => {
    const { entries } = planPackageArchive({ docs: [{ ...template(), contractTemplate: false, s3_key: 'general/tpl.docx' },
      { ...template('Шаблон договора подряда'), unavailable: 'Сервер не ответил за 20 с' }] }, { fetchTemplate: async () => { throw new Error('не звать') } })
    const { bytes, added, failed } = await buildTenderArchive(entries, async (entry) => bytesOf(entry.s3Key), { retries: 0 })
    assert.equal(added, 1)
    assert.equal(textOf(new PizZip(bytes), 'Документы/Шаблон договора подряда.docx'), 'general/tpl.docx')
    assert.deepEqual(failed.map((f) => f.error), ['Сервер не ответил за 20 с'])
  })

  it('не скачавшийся файл — в «Не скачано.txt» со своей первой строкой; запись без ключа и без своего способа — пропуск', async () => {
    const { entries } = planPackageArchive({ docs: [doc('ТЗ.pdf'), template(), { id: 'x', file_name: 'Без ключа.pdf' }] },
      { fetchTemplate: async () => { throw new Error('Шаблона нет') } })
    const { bytes, added, failed } = await buildTenderArchive(entries, async () => bytesOf('тз'), { failedHint: PACKAGE_FAILED_HINT, retries: 0 })
    assert.equal(added, 1)
    assert.deepEqual(failed.map((f) => [f.entry.fileName, f.error]), [
      ['Шаблон договора подряда.docx', 'Шаблона нет'],
      ['Без ключа.pdf', 'файл не найден в хранилище'],
    ])
    const list = textOf(new PizZip(bytes), FAILED_LIST_NAME)
    assert.ok(list.includes(PACKAGE_FAILED_HINT), list)
    assert.ok(list.includes('Документы — Шаблон договора подряда.docx: Шаблона нет'), list)
    assert.ok(!list.includes('Участники'), 'подсказка участников тендера сюда не попадает')
  })
})
