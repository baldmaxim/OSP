// Книги Excel «Файлов ВОР» для импорта позиций (src/utils/vorImportBooks.js): какие вложения Excel, как назвать ВОР, какая книга
// актуальная и когда состав ведёт EstiMat. Без браузера; окна и сценарии — vor-auto-import-ui.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isExcelFileName, estimateNameFromFile, currentExcelBook, liveManagedEstimate, liveLinkCheck, LIVE_MANAGED_HINT, LIVE_UNKNOWN_HINT, BOOK_UNRESOLVED_HINT,
} from '../../src/utils/vorImportBooks.js'

describe('Книги ВОР для импорта', () => {
  it('Excel — xlsx, xlsm, xls в любом регистре; PDF и прочее — нет', () => {
    for (const name of ['ВОР.xlsx', 'ВОР.XLSM', 'ВОР.xls', ' ВОР 2.Xlsx ']) assert.equal(isExcelFileName(name), true, name)
    for (const name of ['ВОР.pdf', 'ВОР.xlsb', 'ВОР.xlsx.pdf', 'ВОР', '', null, undefined]) assert.equal(isExcelFileName(name), false, String(name))
  })

  it('название ВОР — имя файла без расширения; пустое — «ВОР»', () => {
    assert.equal(estimateNameFromFile('ВОР Корпус 1.xlsx'), 'ВОР Корпус 1')
    assert.equal(estimateNameFromFile('Смета. Раздел 2.xlsm'), 'Смета. Раздел 2')
    assert.equal(estimateNameFromFile('.xlsx'), 'ВОР')
    assert.equal(estimateNameFromFile(''), 'ВОР')
  })

  it('актуальная книга — самая свежая текущая версия Excel; прежняя версия и PDF не берутся', () => {
    const doc = (id, file_name, created_at, version_group_id = null) => ({ id, file_name, created_at, version_group_id })
    const docs = [
      doc('a1', 'ВОР фасад.xlsx', '2026-10-01T10:00:00Z', 'g1'),
      doc('a2', 'ВОР фасад изм.1.xlsx', '2026-11-01T10:00:00Z', 'g1'),
      doc('b', 'ВОР кровля.xlsx', '2026-10-20T10:00:00Z'),
      doc('c', 'ВОР.pdf', '2026-12-01T10:00:00Z'),
    ]
    assert.equal(currentExcelBook(docs).id, 'a2', 'у фасада текущая — вторая версия, она свежее кровли; PDF новее, но не Excel')
    assert.equal(currentExcelBook(docs.filter((d) => d.id !== 'a2')).id, 'b', 'без второй версии текущая у фасада — первая, кровля свежее')
    assert.equal(currentExcelBook([doc('c', 'ВОР.pdf', '2026-12-01T10:00:00Z')]), null, 'только PDF — книги нет')
    assert.equal(currentExcelBook([]), null)
    assert.equal(currentExcelBook(null), null)
  })

  it('состав ведёт EstiMat: у живого слота то же название и связь не отвязана', () => {
    const slot = (estimateName, ...states) => ({ slotId: estimateName, estimateName, links: states.map((state) => ({ state })) })
    const slots = [slot('Корпус 1', 'active'), slot('Корпус 2', 'frozen'), slot('Корпус 3', 'ended'), slot('Корпус 4'), slot(null, 'active')]
    assert.equal(liveManagedEstimate(slots, 'Корпус 1'), true)
    assert.equal(liveManagedEstimate(slots, 'Корпус 2'), true, 'замороженная связь — состав всё ещё EstiMat')
    assert.equal(liveManagedEstimate(slots, 'Корпус 3'), false, 'отвязанная связь — состав обычный')
    assert.equal(liveManagedEstimate(slots, 'Корпус 4'), false, 'слот без связей')
    assert.equal(liveManagedEstimate(slots, 'Другой ВОР'), false)
    assert.equal(liveManagedEstimate(slots, ''), false)
    assert.equal(liveManagedEstimate(null, 'Корпус 1'), false)
    assert.equal(LIVE_MANAGED_HINT, 'Состав ВОР ведёт EstiMat — загрузите выпуск в карточке связи')
  })

  it('проверка связей EstiMat: нет живых ВОР / прочитана / читается / не удалось', () => {
    const summary = { slots: [] }
    assert.equal(liveLinkCheck({ allowed: false }), 'absent', 'у экрана нет живых ВОР')
    assert.equal(liveLinkCheck({ allowed: true, summary }), 'ready')
    assert.equal(liveLinkCheck({ allowed: true }), 'loading', 'сводку ещё читают — окно ждёт')
    assert.equal(liveLinkCheck({ allowed: true, hasData: true }), 'unknown', 'пришла сводка не этого тендера или объекта — проверить нельзя')
    // Интеграции нет — связей быть не может: автоимпорт не блокируется (в том числе на прежнем портале — 404 без кода).
    for (const error of [{ status: 404, code: null }, { status: 404, code: 'no_schema' }, { status: 503, code: 'not_configured' }, { status: 403, code: 'integration_disabled' }]) {
      assert.equal(liveLinkCheck({ allowed: true, error }), 'absent', JSON.stringify(error))
    }
    // Не удалось прочитать (сеть, EstiMat недоступен, отказ шлюза) — связи могут быть: окно не открываем.
    for (const error of [{ status: 0, code: null }, { status: 503, code: 'estimat_unavailable' }, { status: 502, code: null }, { status: 500, code: 'db_error' }, { status: 403, code: 'forbidden' }]) {
      assert.equal(liveLinkCheck({ allowed: true, error }), 'unknown', JSON.stringify(error))
    }
    assert.equal(liveLinkCheck({ allowed: true, summary, error: { status: 503, code: 'estimat_unavailable' } }), 'ready', 'прочитанная сводка важнее прежней ошибки')
    assert.equal(liveLinkCheck(), 'absent')
    assert.equal(LIVE_UNKNOWN_HINT, 'Не удалось проверить связь с EstiMat — загрузите позиции позже или через «Импорт из Excel»')
    assert.match(BOOK_UNRESOLVED_HINT, /Не удалось определить ВОР/)
  })
})
