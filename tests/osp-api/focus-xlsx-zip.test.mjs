// Формат и пределы книги «Контур.Фокус»: ZIP (центральный каталог, методы, шифрование, zip64, бомба, CRC), тип книги,
// запреты и пределы XML, лист и заголовки. Всё идёт через parseFocusWorkbook — ошибка файла возвращается кодом.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { parseFocusWorkbook } from '../../server/osp-api/src/lib/focus/parse.js'
import { openZip } from '../../server/osp-api/src/lib/focus/zip.js'
import { resolveLimits } from '../../server/osp-api/src/lib/focus/limits.js'
import {
  INN_A, XLSM_TYPE, buildXlsx, buildZip, focusBook, headerRow, text,
} from './lib/focus-xlsx-builder.mjs'

const row = (extra = {}) => ({ B: text(INN_A), F: text('Действует'), ...extra })
const good = (options = {}) => focusBook([row()], options)
const code = async (buf, limits) => (await parseFocusWorkbook(buf, { limits })).code
const SHEET = 'xl/worksheets/sheet1.xml'
const sheetOf = (xml) => ({ [SHEET]: { data: xml } })

describe('ZIP: структура', () => {
  it('исправная книга читается: deflate и store', async () => {
    assert.equal((await parseFocusWorkbook(good())).ok, true)
    assert.equal((await parseFocusWorkbook(good({ buildOptions: { method: 0 } }))).ok, true)
  })
  it('не ZIP, пустой и обрезанный файл — not_zip', async () => {
    assert.equal(await code(Buffer.alloc(0)), 'not_zip')
    assert.equal(await code(Buffer.from('это не архив, а обычный текст длиннее заголовка')), 'not_zip')
    assert.equal(await code(Buffer.from('PK\u0003\u0004 и ничего больше, хвост хвост хвост')), 'not_zip')
    const buf = good()
    assert.equal(await code(buf.subarray(0, Math.floor(buf.length / 2))), 'not_zip')
    assert.equal(await code(buf.subarray(0, buf.length - 5)), 'not_zip')
  })
  it('подпись конца каталога внутри комментария не сбивает чтение', async () => {
    const buf = focusBook([row()], { buildOptions: { zipOptions: { comment: 'x PK\u0005\u0006 y' } } })
    assert.equal((await parseFocusWorkbook(buf)).ok, true)
  })
  it('повреждённые сжатые данные и несовпадение CRC — not_zip', async () => {
    const broken = Buffer.from(good())
    const at = broken.indexOf(Buffer.from('xl/worksheets/sheet1.xml')) + 'xl/worksheets/sheet1.xml'.length + 6
    broken[at] ^= 0xff
    assert.equal(await code(broken), 'not_zip')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { crc: 12345 } } } })), 'not_zip')
  })
  it('шифрование, zip64, метод сжатия, многотомный архив — zip_unsupported', async () => {
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { flags: 1 } } } })), 'zip_unsupported')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { flags: 0x40 } } } })), 'zip_unsupported')
    const zip64Extra = Buffer.concat([Buffer.from([1, 0, 8, 0]), Buffer.alloc(8)])
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { centralExtra: zip64Extra } } } })), 'zip_unsupported')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { method: 9, raw: Buffer.from('zz') } } } })), 'zip_unsupported')
    assert.equal(await code(focusBook([row()], { buildOptions: { zipOptions: { zip64Locator: true } } })), 'zip_unsupported')
    assert.equal(await code(focusBook([row()], { buildOptions: { zipOptions: { totalEntries: 0xffff } } })), 'zip_unsupported')
    assert.equal(await code(focusBook([row()], { buildOptions: { zipOptions: { cdSizeOverride: 0xffffffff } } })), 'zip_unsupported')
    assert.equal(await code(focusBook([row()], { buildOptions: { zipOptions: { diskNumber: 1 } } })), 'zip_unsupported')
  })
  it('повторяющиеся имена и расхождение локального заголовка с каталогом — not_zip', async () => {
    assert.equal(await code(focusBook([row()], { buildOptions: { extraParts: [{ name: 'XL/Worksheets/Sheet1.xml', data: '<x/>' }] } })), 'not_zip')
    assert.equal(await code(focusBook([row()], { buildOptions: { extraParts: [{ name: SHEET, data: '<x/>' }] } })), 'not_zip')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { localName: 'xl/worksheets/other.xml' } } } })), 'not_zip')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { compressedSize: 5 } } } })), 'not_zip')
    // Данные части выходят за пределы своего места: перекрытие с соседней частью.
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { 'xl/styles.xml': { compressedSize: 100000 } } } })), 'not_zip')
  })
  it('размер без сжатия обязан совпадать со сжатым', () => {
    const zip = buildZip([{ name: 'a.txt', data: 'abc', method: 0, compressedSize: 2 }])
    assert.throws(() => openZip(zip, resolveLimits()), (e) => e.code === 'not_zip')
  })
})

describe('ZIP: пределы и «бомба»', () => {
  const bomb = (size) => zlib.deflateRawSync(Buffer.alloc(size))
  // Сжатый поток нулей заданного размера: пишем порциями, не собирая в памяти несколько ГиБ.
  async function bombRaw(totalBytes) {
    const deflate = zlib.createDeflateRaw()
    const out = []
    deflate.on('data', (c) => out.push(c))
    const piece = Buffer.alloc(64 * 1024 * 1024)
    for (let done = 0; done < totalBytes; done += piece.length) {
      if (!deflate.write(piece)) await new Promise((resolve) => deflate.once('drain', resolve))
    }
    await new Promise((resolve) => { deflate.on('end', resolve); deflate.end() })
    return Buffer.concat(out)
  }
  // Сколько байт реально выдала распаковка: подменяем фабрику потока в zlib (её вызывает читатель ZIP) счётчиком вывода.
  async function withInflateCounter(fn) {
    const descriptor = Object.getOwnPropertyDescriptor(zlib, 'createInflateRaw')
    let produced = 0
    Object.defineProperty(zlib, 'createInflateRaw', {
      ...descriptor,
      value: (...args) => {
        const stream = descriptor.value.apply(zlib, args)
        stream.on('data', (chunk) => { produced += chunk.length })
        return stream
      },
    })
    try { return { result: await fn(), produced: () => produced } } finally { Object.defineProperty(zlib, 'createInflateRaw', descriptor) }
  }
  it('объявлено мало, распаковывается много — zip_limit, распаковка останавливается после первой порции входа', async () => {
    const raw = await bombRaw(1024 * 1024 * 1024) // 1 ГиБ нулей
    assert.ok(raw.length < 4 * 1024 * 1024, `сжатая бомба: ${raw.length}`)
    const buf = focusBook([row()], { buildOptions: { overrides: { [SHEET]: { raw, size: 100, crc: 0 } } } })
    const counted = await withInflateCounter(() => parseFocusWorkbook(buf))
    assert.equal(counted.result.code, 'zip_limit')
    // Вход подаётся порциями по 4 КиБ: перерасход ограничен сжатием одной порции (≈1000:1), а не размером бомбы.
    assert.ok(counted.produced() <= 8 * 1024 * 1024, `распаковано ${counted.produced()} байт при объявленных 100`)
    assert.ok(counted.produced() > 100, 'счётчик действительно считает вывод')
  })
  it('бомба с честным большим размером, но выше предела части: до распаковки', async () => {
    const raw = await bombRaw(256 * 1024 * 1024)
    const buf = focusBook([row()], { buildOptions: { overrides: { [SHEET]: { raw, size: 256 * 1024 * 1024, crc: 0 } } } })
    const counted = await withInflateCounter(() => parseFocusWorkbook(buf, { limits: { partBytes: 64 * 1024 * 1024 } }))
    assert.equal(counted.result.code, 'zip_limit')
    assert.ok(counted.produced() < 64 * 1024, `распаковано ${counted.produced()} байт: объявленный размер больше предела — часть не распаковывалась (учтены только малые части книги)`)
  })
  it('бомба укладывается в объявленный размер, но превышает предел части во время распаковки', async () => {
    const size = 48 * 1024 * 1024
    const raw = await bombRaw(size)
    const buf = focusBook([row()], { buildOptions: { overrides: { [SHEET]: { raw, size, crc: 0 } } } })
    const counted = await withInflateCounter(() => parseFocusWorkbook(buf, { limits: { partBytes: 100 * 1024 * 1024, totalBytes: 8 * 1024 * 1024 } }))
    assert.equal(counted.result.code, 'zip_limit')
    assert.ok(counted.produced() <= 8 * 1024 * 1024 + 8 * 1024 * 1024, `распаковано ${counted.produced()} байт при пределе суммы 8 МиБ`)
  })
  it('объявлено слишком много: часть, сумма частей, файл, число записей', async () => {
    assert.equal(await code(good(), { partBytes: 500 }), 'zip_limit')
    assert.equal(await code(good(), { totalBytes: 2000 }), 'zip_limit')
    assert.equal(await code(good(), { fileBytes: 1000 }), 'zip_limit')
    assert.equal(await code(good(), { zipEntries: 3 }), 'zip_limit')
    const huge = focusBook([row()], { buildOptions: { overrides: { [SHEET]: { size: 0xfffffffe } } } })
    assert.equal(await code(huge), 'zip_limit', 'объявленный размер больше предела части — до распаковки')
  })
  it('распаковано меньше объявленного — not_zip', async () => {
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { [SHEET]: { size: 1_000_000, crc: 0 } } } })), 'not_zip')
  })
  it('неизвестный предел или нечисло в параметрах — ошибка программы', async () => {
    await assert.rejects(() => parseFocusWorkbook(good(), { limits: { cells: 0 } }), TypeError)
    await assert.rejects(() => parseFocusWorkbook(good(), { limits: { nope: 1 } }), TypeError)
  })
})

describe('книга: тип, XML, лист, заголовки', () => {
  it('.xlsm, чужой тип и ZIP без книги — not_xlsx', async () => {
    assert.equal(await code(good({ buildOptions: { mainType: XLSM_TYPE } })), 'not_xlsx')
    assert.equal(await code(good({ buildOptions: { mainType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' } })), 'not_xlsx')
    assert.equal(await code(buildZip([{ name: 'readme.txt', data: 'привет' }])), 'not_xlsx')
    assert.equal(await code(good({ buildOptions: { drop: ['_rels/.rels'] } })), 'not_xlsx')
    assert.equal(await code(good({ buildOptions: { drop: ['xl/worksheets/sheet1.xml'] } })), 'not_xlsx')
  })
  it('DOCTYPE и объявление сущности в любой части — xml_invalid', async () => {
    const doctype = '<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY x "y">]><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>'
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: sheetOf(doctype) } })), 'xml_invalid')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { 'xl/sharedStrings.xml': { data: doctype } } } })), 'xml_invalid')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: { 'xl/workbook.xml': { data: doctype } } } })), 'xml_invalid')
  })
  it('оборванный и несогласованный XML листа — xml_invalid', async () => {
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: sheetOf('<worksheet><sheetData><row r="1">') } })), 'xml_invalid')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: sheetOf('<worksheet><sheetData></worksheet>') } })), 'xml_invalid')
    assert.equal(await code(focusBook([row()], { buildOptions: { overrides: sheetOf('') } })), 'xml_invalid')
  })
  it('предел глубины и числа элементов XML — xml_limit', async () => {
    assert.equal(await code(good(), { xmlDepth: 2 }), 'xml_limit')
    assert.equal(await code(good(), { xmlElements: 10 }), 'xml_limit')
  })
  it('предел числа ячеек и строк листа — cells_limit', async () => {
    assert.equal(await code(good(), { cells: 10 }), 'cells_limit')
    assert.equal(await code(good(), { rows: 1 }), 'cells_limit')
    assert.equal((await parseFocusWorkbook(good(), { limits: { rows: 2 } })).ok, true)
  })
  it('нет листа и несколько листов — sheet_missing / sheet_ambiguous', async () => {
    assert.equal(await code(focusBook([row()], { sheetName: 'Лист1' })), 'sheet_missing')
    const rows = [headerRow(), row()]
    const two = buildXlsx({ sheets: [{ name: 'Список организаций', rows }, { name: ' СПИСОК  организаций ', rows }] })
    assert.equal(await code(two), 'sheet_ambiguous')
    const other = buildXlsx({ sheets: [{ name: 'Свод', rows: [['x']] }, { name: 'СПИСОК ОРГАНИЗАЦИЙ', rows }] })
    const ok = await parseFocusWorkbook(other)
    assert.equal(ok.ok, true, 'регистр и пробелы в названии листа не важны')
    assert.equal(ok.sheet, 'СПИСОК ОРГАНИЗАЦИЙ')
  })
  it('нет обязательных столбцов — header_missing со списком; двойной заголовок — header_duplicate', async () => {
    const missing = await parseFocusWorkbook(focusBook([row()], { headers: { B: null, F: 'Состояние', BD: null } }))
    assert.equal(missing.code, 'header_missing')
    assert.deepEqual(missing.missing, ['inn', 'status', 'checks'])
    assert.match(missing.detail, /ИНН/)
    const dup = await parseFocusWorkbook(focusBook([row()], { headers: { AZ: 'инн' } }))
    assert.equal(dup.code, 'header_duplicate')
    assert.deepEqual(dup.fields, ['inn'])
    const bothFullNames = await parseFocusWorkbook(focusBook([row()], { headers: { AZ: 'Полное наименование' } }))
    assert.equal(bothFullNames.code, 'header_duplicate')
    assert.deepEqual(bothFullNames.fields, ['fullName'])
    const noHeaderRow = buildXlsx({ sheets: [{ name: 'Список организаций', rows: [{ row: 5, cells: row() }] }] })
    assert.equal(await code(noHeaderRow), 'header_missing')
    assert.equal(await code(buildXlsx({ sheets: [{ name: 'Список организаций', rows: [] }] })), 'header_missing')
  })
  it('detail — простой текст без содержимого ячеек', async () => {
    const secret = 'СЕКРЕТНОЕ-ЗНАЧЕНИЕ-ЯЧЕЙКИ'
    const res = await parseFocusWorkbook(focusBook([row({ A: text(secret) })], { headers: { BD: secret } }))
    assert.equal(res.code, 'header_missing')
    assert.ok(!JSON.stringify(res).includes(secret))
  })
})
