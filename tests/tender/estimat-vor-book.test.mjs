// Э7a: реальные ответы контракта ред.4 и синтетика. Только генератор и
// действующие разборщики книг; без API, БД, S3 и браузера.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import * as XLSX from 'xlsx'
import PizZip from 'pizzip'
import { buildEstimatBasis } from '../../src/utils/estimatLiveDiff.js'
import {
  ESTIMAT_VOR_GENERATOR_VERSION, ESTIMAT_VOR_MAX_BOOK_BYTES, ESTIMAT_VOR_DEFAULT_LIMITS, ESTIMAT_VOR_HARD_LIMITS, EstimatVorBookError,
  createEstimatReleaseSnapshot, releaseSnapshotFromBasis, verifyEstimatVorBook, estimateEstimatVorBookLoad,
  estimatBidPositionFits, estimatVorPublicationError, ESTIMAT_VOR_PUBLICATION_LIMITS, isGeneratedEstimatVorBook,
} from '../../src/utils/estimatVorBook.js'
import { buildEstimatVorBook } from './lib/estimat-vor-machine-book.mjs'
import { readBidWorkbook, readBidFileBytes, buildBidPositions } from '../../src/utils/bidVor.js'
import { FILL_MAX_BYTES, fillBidVorBytes } from '../../src/utils/bidVorFill.js'
import { readMaterialsWorkbookBytes, readMaterialsFromWorkbook, parseVorFileBytes } from '../../src/utils/vorMaterialsSheet.js'
import { buildSupplyPositions } from '../../src/utils/vorMaterials.js'

const sample = name => JSON.parse(fs.readFileSync(new URL('../../integration/osp-tender/samples/content-200-' + name + '.json', import.meta.url), 'utf8')).response.body.data
const linkOf = data => ({ projectId: data.projectId, estimateId: data.estimateId, sourceVorId: data.vorId, sourceVorNo: data.vorNo })
const read = bytes => XLSX.read(bytes, { type: 'array', cellFormula: true, cellStyles: false, sheetStubs: true })
const write = wb => new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }))
const clean = s => s.replace(/\s+/g, ' ').trim()
const sourcePosition = r => ({ name: clean(r.description), unit: clean(r.unit), volume: r.quantity })
const posOf = data => ({ works: data.rows.map(sourcePosition), materials: data.rows.flatMap(r => r.materials.map(sourcePosition)) })
const value = (ws, r, c) => ws[XLSX.utils.encode_cell({ r, c })]?.v
const sheetsData = wb => Object.values(wb.Sheets).flatMap(ws => Object.entries(ws).filter(([k]) => !k.startsWith('!')).map(([, c]) => c))
const failCode = code => err => err instanceof EstimatVorBookError && err.code === code && !err.message.includes('СЕКРЕТ')
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sortedObject = v => Array.isArray(v) ? v.map(sortedObject) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortedObject(v[k])])) : v
const id = (prefix, n) => `${prefix}0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

describe('Э7a: канонический снимок и книга ВОР', () => {
  it('действительные 200 regular/removed/архив/пометка: снимок восстановим из неизменяемого базиса, без удалённых строк', () => {
    assert.equal(ESTIMAT_VOR_GENERATOR_VERSION, 'estimat-vor-1')
    assert.equal(ESTIMAT_VOR_MAX_BOOK_BYTES, FILL_MAX_BYTES)
    for (const name of ['regular', 'removed', 'archived', 'deletion-marked']) {
      const data = sample(name)
      data.projectId = data.projectId.toUpperCase()
      data.estimateId = data.estimateId.toUpperCase()
      data.vorId = data.vorId.toUpperCase()
      const snapshot = createEstimatReleaseSnapshot(data)
      const basis = sortedObject(buildEstimatBasis(data)) // порядок ключей JSONB может отличаться
      const link = { ...linkOf(data), sourceVorId: data.vorId.toLowerCase(), sourceName: 'Переименован после выпуска' }
      const rebuilt = releaseSnapshotFromBasis(basis, link)
      assert.deepEqual(rebuilt, snapshot)
      assert.equal(Object.isFrozen(snapshot.rows[0]?.materials ?? snapshot.rows), true)
      assert.equal(JSON.stringify(rebuilt), JSON.stringify(snapshot))
      assert.equal(hash(rebuilt), hash(snapshot))
      assert.equal(snapshot.source.vorId, data.vorId.toLowerCase())
      assert.equal(snapshot.source.name, data.name)
      assert.equal(snapshot.source.archived, data.archived)
      assert.equal(snapshot.source.deletionMarked, data.deletionMarked)
      assert.equal(snapshot.contentToken, data.contentToken)
      assert.equal(snapshot.hashSchemaVersion, data.hashSchemaVersion)
      assert.deepEqual(snapshot.rows.map(r => r.itemId), data.rows.map(r => r.id))
      for (const removed of data.removed) assert.ok(!snapshot.rows.some(r => r.itemId === removed.itemId))
      assert.doesNotMatch(JSON.stringify(snapshot), /"priceToken"|"unitPrice"|"total"|"removed"|"currentRevision"|"rateId"|"externalRef"/)
      const bytes = buildEstimatVorBook(snapshot)
      const result = verifyEstimatVorBook(bytes, snapshot)
      const expected = posOf(data)
      assert.deepEqual(result, { empty: !data.rows.length, workRows: expected.works.length, materialRows: expected.materials.length,
        workPositions: buildBidPositions('work', expected.works).length, materialPositions: buildBidPositions('material', expected.materials).length, publicationError: data.rows.length ? null : 'empty' })
      assert.equal(bytes[0], 0x50)
      assert.equal(bytes[1], 0x4b)
      assert.ok(bytes.byteLength < FILL_MAX_BYTES)
    }
  })

  it('все строки снимка пригодны для JSONB до XLSX, в том числе непечатные поля и фильтры', () => {
    for (const mutate of [
      d=>{d.filters.floorsText='СЕКРЕТ\u0000'},
      d=>{d.filters.categories[0].name='СЕКРЕТ\uD800'},
      d=>{d.rows[0].printed.notes='СЕКРЕТ\u0000'},
      d=>{d.rows[0].locationTagName='СЕКРЕТ\uDC00'},
    ]) {
      const d=sample('regular');mutate(d)
      assert.throws(()=>createEstimatReleaseSnapshot(d),failCode('invalid_snapshot'))
      assert.throws(()=>releaseSnapshotFromBasis(buildEstimatBasis(d),linkOf(d)),failCode('invalid_snapshot'))
    }
    const d=sample('regular')
    d.filters.floorsText='😀'
    d.rows[0].printed.notes='Текст 🧱'
    const snapshot=createEstimatReleaseSnapshot(d)
    const bytes=buildEstimatVorBook(snapshot)
    assert.equal(snapshot.filters.floorsText,'😀')
    assert.deepEqual(releaseSnapshotFromBasis(buildEstimatBasis(d),linkOf(d)),snapshot)
    assert.equal(verifyEstimatVorBook(bytes,snapshot).publicationError,null)
    const bad=structuredClone(snapshot);bad.filters.floorsText='СЕКРЕТ\u0000'
    assert.throws(()=>buildEstimatVorBook(bad),failCode('invalid_snapshot'))
    assert.throws(()=>verifyEstimatVorBook(bytes,bad),failCode('invalid_snapshot'))
  })

  it('регистр UUID категории и вида не разбивает раздел, написание UUID в снимке сохраняется', () => {
    const d=sample('regular')
    d.rows[0].costCategoryId='abcdefff-0000-4000-8000-000000000001'
    d.rows[0].costTypeId='fedcbaaa-0000-4000-8000-000000000001'
    d.rows[1].costCategoryId=d.rows[0].costCategoryId.toUpperCase()
    d.rows[1].costTypeId=d.rows[0].costTypeId.toUpperCase()
    d.rows[1].printed.costCategoryName=d.rows[0].printed.costCategoryName
    d.rows[1].printed.costTypeName=d.rows[0].printed.costTypeName
    const snapshot=createEstimatReleaseSnapshot(d),bytes=buildEstimatVorBook(snapshot)
    assert.equal(snapshot.rows[1].costTypeId,d.rows[1].costTypeId)
    assert.equal(snapshot.rows[1].costCategoryId,d.rows[1].costCategoryId)
    assert.equal(readBidFileBytes(bytes).structure.filter(r=>r.type==='section').length,2)
    assert.equal(verifyEstimatVorBook(bytes,snapshot).publicationError,null)
  })

  it('листы, объёмы и порядок — настоящие кабинет/снабжение; места и расход не умножают количество', () => {
    const data = sample('regular')
    const snapshot = createEstimatReleaseSnapshot(data)
    const bytes = buildEstimatVorBook(snapshot)
    const wb = read(bytes), parsed = readBidFileBytes(bytes), expected = posOf(data)
    assert.deepEqual(wb.SheetNames, ['ВОР','Работы','Материалы'])
    assert.deepEqual(parsed, readBidWorkbook(wb))
    assert.deepEqual(parsed.works, buildBidPositions('work', expected.works))
    assert.deepEqual(parsed.materials, buildBidPositions('material', expected.materials))
    const { structure } = parsed
    assert.deepEqual(structure.filter(r => r.type === 'work').map(r => ({ name:r.name,unit:r.unit,volume:r.volume })), expected.works)
    assert.deepEqual(structure.filter(r => r.type === 'material').map(r => ({ name:r.name,unit:r.unit,volume:r.volume })), expected.materials)
    assert.equal(structure.filter(r => r.type === 'work')[0].volume, 1250.5, 'две локации, один объём')
    assert.equal(structure.filter(r => r.type === 'material')[1].volume, 1313.03, 'qtyRatio не умножается повторно')
    assert.equal(structure[0].type, 'section')
    assert.match(structure[0].name,/Категория: Отделочные работы/)
    assert.equal(structure[1].type, 'section')
    assert.match(structure[1].name,/Вид: Штукатурные работы/)
    const vor = wb.Sheets['ВОР'], first = structure.find(r=>r.type==='work').row
    assert.equal(value(vor,first-1,5),data.rows[0].printed.locationLabel)
    assert.equal(value(vor,first-1,8),data.rows[0].printed.typeName)
    assert.equal(value(vor,first-1,9),'АР-1\nКЖ-2.1 — 2026-11-02')
    assert.equal(value(vor,first-1,12),data.rows[0].printed.composition)
    assert.equal(value(vor,first-1,13),data.rows[0].id)
    const second = structure.filter(r => r.type==='work')[1].row
    assert.equal(value(vor,second-1,10),data.rows[1].printed.notes)
    assert.equal(value(vor,second-1,11),data.rows[1].printed.files.join('\n'))
    const mat = structure.find(r => r.type==='material').row
    assert.equal(value(vor,mat-1,13),data.rows[0].id)
    assert.equal(value(vor,mat-1,14),data.rows[0].materials[0].id)
    assert.equal(value(vor,mat-1,15),data.rows[0].materials[0].materialId)
    const supply = readMaterialsFromWorkbook(readMaterialsWorkbookBytes(bytes))
    assert.deepEqual(supply.rows.map(({name,unit,volume}) => ({name,unit,volume})), expected.materials)
    assert.deepEqual(parseVorFileBytes(bytes).positions, buildSupplyPositions(expected.materials))
  })

  it('дубли по нормализованным именам и единицам: каждый экземпляр один раз, исходный порядок с повтором раздела', () => {
    const data = sample('regular')
    const first = data.rows[0]
    // Та же позиция с иной записью единицы/пробелами, а также тот же материал
    // в двух работах. qtyRatio намеренно большой: берём только quantity.
    const third = structuredClone(first)
    third.id=id('a',200)
    third.description='  ' + first.description.toUpperCase().replaceAll(' ','  ') + '  '
    third.unit='м²'
    third.quantity=0.00006
    third.materials=first.materials.map((m,i)=>({ ...m, id:id('b',200+i), itemId:third.id, quantity:0.00006, qtyRatio:999 }))
    data.rows.push(third)
    const fourth = { ...structuredClone(third), id:id('a',201), quantity:1.12345, materials:[] }
    // Отличная единица не сливается с метрами; повтор категории после другой
    // строки сохраняет порядок, а не группировку с перестановкой работ.
    fourth.description=first.description
    fourth.unit='шт'
    data.rows.push(fourth)
    const snapshot=createEstimatReleaseSnapshot(data)
    const bytes=buildEstimatVorBook(snapshot)
    const parsed=readBidFileBytes(bytes)
    const expected=posOf(data)
    const result=verifyEstimatVorBook(bytes,snapshot)
    assert.equal(result.workRows,4)
    assert.equal(result.workPositions,3)
    assert.equal(result.materialRows,5)
    assert.equal(result.materialPositions,3)
    assert.deepEqual(parsed.works,buildBidPositions('work',expected.works))
    assert.deepEqual(parsed.materials,buildBidPositions('material',expected.materials))
    assert.deepEqual(parsed.structure.filter(r=>r.type==='work').map(r=>r.volume),data.rows.map(r=>r.quantity))
    assert.deepEqual(parsed.structure.filter(r=>r.type==='work').map(r=>r.num),['1','2','3','4'])
    assert.deepEqual(parsed.structure.filter(r=>r.type==='material').map(r=>r.volume),data.rows.flatMap(r=>r.materials.map(m=>m.quantity)))
    assert.deepEqual(parseVorFileBytes(bytes).positions,buildSupplyPositions(expected.materials))
  })

  it('цены и внутренние поля не попадают ни в снимок, ни в XLSX даже из лишних свойств; строки =... литеральны', () => {
    const data=sample('regular')
    const secret=987654321.12345
    const token='sha256:'+'f'.repeat(64)
    data.priceToken=token
    data.extra='СЕКРЕТ'
    data.rows[0].description='=SUM(1,2)'
    data.rows[0].printed.notes='@текст\n+строка\t😀'
    data.rows[0].printed.composition='-буквальный состав'
    data.rows[0].printed.extra='СЕКРЕТ'
    for (const row of data.rows) {
      row.unitPrice=secret; row.total=secret; row.extra='СЕКРЕТ'
      for (const m of row.materials) { m.unitPrice=secret; m.total=secret; m.extra='СЕКРЕТ' }
    }
    const snapshot=createEstimatReleaseSnapshot(data)
    assert.doesNotMatch(JSON.stringify(snapshot), /priceToken|unitPrice|"total"|СЕКРЕТ|987654321/)
    const basis=buildEstimatBasis(data); basis.rows[0].unitPrice=secret; basis.filters.extra='СЕКРЕТ'
    assert.deepEqual(releaseSnapshotFromBasis(basis,linkOf(data)),snapshot)
    // Даже лишние поля готового JSON снимка перепроецируются.
    const unexpected=structuredClone(snapshot)
    unexpected.priceToken=token; unexpected.rows[0].materials[0].total=secret; unexpected.rows[0].printed.extra='СЕКРЕТ'
    const bytes=buildEstimatVorBook(unexpected), wb=read(bytes)
    assert.equal(wb.Sheets['Работы'].B2.t,'s')
    assert.equal(wb.Sheets['Работы'].B2.v,'=SUM(1,2)')
    for(const cell of sheetsData(wb)) {
      assert.equal(cell.f,undefined); assert.equal(cell.F,undefined)
      assert.notEqual(cell.v,secret)
      assert.doesNotMatch(String(cell.v), /СЕКРЕТ|987654321/)
    }
    const zip=new PizZip(bytes)
    for(const [filename,file] of Object.entries(zip.files)) {
      if (!file.dir && filename.endsWith('.xml')) assert.doesNotMatch(file.asText(), /СЕКРЕТ|987654321|priceToken|unitPrice|sha256:f{64}/)
    }
    for (const sheet of ['Работы','Материалы']) {
      const ws=wb.Sheets[sheet], range=XLSX.utils.decode_range(ws['!ref'])
      for(let r=1;r<=range.e.r;r++) {
        assert.ok(value(ws,r,4)==null || value(ws,r,4)==='')
        assert.ok(value(ws,r,5)==null || value(ws,r,5)==='')
      }
    }
    assert.equal(verifyEstimatVorBook(bytes,unexpected).empty,false)
  })

  it('blank цену и примечание можно заполнить штатным кабинетом; человеческий ВОР остаётся без изменений', () => {
    const snapshot=createEstimatReleaseSnapshot(sample('regular'))
    const bytes=buildEstimatVorBook(snapshot), initial=read(bytes)
    const parsed=readBidFileBytes(bytes)
    const rates=new Map([...parsed.works,...parsed.materials].map(p=>[p.key,{price:123.45,note:'Цена подрядчика'}]))
    const result=fillBidVorBytes(bytes,{rates})
    assert.ok(result.bytes,JSON.stringify(result))
    assert.equal(result.stats.prices,5)
    assert.equal(result.stats.notes,5)
    const filled=read(result.bytes)
    for(const sheet of ['Работы','Материалы']) {
      const ws=filled.Sheets[sheet], range=XLSX.utils.decode_range(ws['!ref'])
      for(let r=1;r<=range.e.r;r++) {
        assert.equal(value(ws,r,4),123.45)
        assert.equal(value(ws,r,5),'Цена подрядчика')
      }
    }
    assert.deepEqual(filled.Sheets['ВОР'],initial.Sheets['ВОР'])
    assert.deepEqual(readBidFileBytes(result.bytes),parsed)
    assert.throws(()=>verifyEstimatVorBook(result.bytes,snapshot),failCode('verification_failed'),'заполненное КП не исходный выпуск')
  })

  it('подпись исходной ВОР, похожая на анкету, не становится полем для записи ответов', () => {
    const d=sample('regular')
    d.name='Квалификационные испытания'
    d.rows[0].printed.costTypeName='Наличие СРО'
    const snapshot=createEstimatReleaseSnapshot(d),bytes=buildEstimatVorBook(snapshot)
    const wb=read(bytes)
    assert.equal(isGeneratedEstimatVorBook(wb),true)
    const near=read(bytes);near.Sheets['ВОР'].B3.v='Код' // ручная форма, не точная форма генератора
    assert.equal(isGeneratedEstimatVorBook(near),false)
    const before=new PizZip(bytes).file('xl/worksheets/sheet1.xml').asText()
    const parsed=readBidFileBytes(bytes)
    const rates=new Map([...parsed.works,...parsed.materials].map(p=>[p.key,{price:123.45,note:'Примечание КП'}]))
    const filled=fillBidVorBytes(bytes,{rates,fields:[{id:'sro',label:'Наличие СРО'}],answers:{sro:'Есть'}})
    assert.ok(filled.bytes)
    assert.equal(filled.stats.answers,0)
    assert.equal(filled.stats.prices,5)
    const after=new PizZip(filled.bytes).file('xl/worksheets/sheet1.xml').asText()
    assert.equal(after,before,'человекочитаемый лист не меняется ни одной ячейкой')
    assert.deepEqual(readBidFileBytes(filled.bytes),parsed)
  })

  it('настоящая анкета, добавленная сотрудником после исходной ВОР, остаётся ручной формой', () => {
    const snapshot=createEstimatReleaseSnapshot(sample('regular'))
    const wb=read(buildEstimatVorBook(snapshot))
    XLSX.utils.sheet_add_aoa(wb.Sheets['ВОР'],[
      ['Квалификационная и контактная информация'],
      ['ИНН', ''],
    ],{origin:-1})
    assert.equal(isGeneratedEstimatVorBook(wb),false)
    const bytes=write(wb), parsed=readBidFileBytes(bytes)
    const rates=new Map([...parsed.works,...parsed.materials].map(p=>[p.key,{price:12}]))
    const filled=fillBidVorBytes(bytes,{rates,fields:[{id:'inn',label:'ИНН'}],answers:{inn:'7701234567'}})
    assert.ok(filled.bytes)
    assert.equal(filled.stats.answers,1)
    assert.equal(filled.stats.prices,5)
    const after=read(filled.bytes).Sheets['ВОР']
    const range=XLSX.utils.decode_range(after['!ref'])
    assert.equal(value(after,range.e.r,1),'7701234567')
  })

  it('пустая единица — штатный ключ и объём, работает кабинет, заполнение и снабжение', () => {
    const d=sample('regular')
    d.rows[0].unit=''
    d.rows[0].materials[0].unit=''
    d.rows[0].materials[1].unit='  '
    const snapshot=createEstimatReleaseSnapshot(d),bytes=buildEstimatVorBook(snapshot)
    assert.equal(snapshot.rows[0].unit,'')
    assert.equal(snapshot.rows[0].materials[1].unit,'  ')
    assert.equal(read(bytes).Sheets['Материалы'].C3.v,'  ')
    const bid=readBidFileBytes(bytes)
    assert.equal(bid.works[0].unit,null)
    assert.equal(bid.works[0].unitKey,'')
    assert.equal(bid.works[0].volume,d.rows[0].quantity)
    assert.equal(bid.materials[0].unitKey,'')
    assert.equal(bid.materials[0].volume,d.rows[0].materials[0].quantity)
    const supply=parseVorFileBytes(bytes).positions
    assert.equal(supply[0].unit,null)
    assert.equal(supply[0].volume,d.rows[0].materials[0].quantity)
    const rates=new Map([...bid.works,...bid.materials].map(p=>[p.key,{price:1.25,note:'КП'}]))
    const filled=fillBidVorBytes(bytes,{rates})
    assert.equal(filled.stats.prices,5)
    assert.equal(verifyEstimatVorBook(bytes,snapshot).publicationError,null)
  })

  it('архив точного состава не теряется из-за пределов ставки: длинное имя/единица, отрицательный и переполненный агрегат', () => {
    const variants=[
      d=>{ d.rows[0].description='Работа ' + 'a'.repeat(1001) },
      d=>{ d.rows[0].unit='x'.repeat(101) },
      d=>{ d.rows[0].quantity=-1.125 },
      d=>{ d.rows[0].quantity=1e13 },
      d=>{ d.rows[0].quantity=1e307 },
    ]
    for (const mutate of variants) {
      const d=sample('regular');mutate(d)
      const snapshot=createEstimatReleaseSnapshot(d),bytes=buildEstimatVorBook(snapshot)
      const work=read(bytes).Sheets['Работы']
      assert.equal(work.B2.v,d.rows[0].description)
      assert.equal(work.C2.v,d.rows[0].unit)
      assert.equal(work.D2.v,d.rows[0].quantity)
      assert.equal(verifyEstimatVorBook(bytes,snapshot).publicationError,'bid_position_limits')
    }
    // Граница агрегируется существующим 4-dec разборщиком, а не новой
    // арифметикой. Две допустимые строки дают недопустимую ставку.
    const d=sample('regular')
    const second={...structuredClone(d.rows[0]),id:id('a',999),quantity:5e12,materials:[]}
    d.rows[0].quantity=5e12
    d.rows.push(second)
    const snap=createEstimatReleaseSnapshot(d)
    const bytes=buildEstimatVorBook(snap)
    assert.equal(readBidFileBytes(bytes).works[0].volume,1e13)
    assert.equal(verifyEstimatVorBook(bytes,snap).publicationError,'bid_position_limits')
  })

  it('технические пределы публикации: реальные агрегаты, кодовые точки, точные пороги и приоритет причин', () => {
    const valid={name:'А'.repeat(999)+'😀',itemKey:'a'.repeat(999),unit:'😀'.repeat(100),unitKey:'x'.repeat(100),volume:9999999999999.9}
    assert.equal(estimatBidPositionFits(valid),true,'char_length, не UTF-16 length')
    assert.equal(estimatBidPositionFits({...valid,unit:null,unitKey:'',volume:0}),true)
    for(const bad of [
      {name:valid.name+'😀'},{itemKey:'a'.repeat(1001)},{unit:'😀'.repeat(101)},{unitKey:'x'.repeat(101)},
      {volume:-0.0001},{volume:1e13},{volume:Infinity},{volume:NaN},
    ]) assert.equal(estimatBidPositionFits({...valid,...bad}),false)
    const lim=ESTIMAT_VOR_PUBLICATION_LIMITS
    const counts={empty:false,byteLength:lim.maxBytes,workPositions:6000,materialPositions:14000,
      structureRows:lim.maxStructureRows,supplyPositions:lim.maxSupplyPositions,invalidBidPositions:false}
    assert.equal(estimatVorPublicationError(counts),null)
    assert.equal(estimatVorPublicationError({...counts,empty:true,byteLength:lim.maxBytes+1}),'empty')
    assert.equal(estimatVorPublicationError({...counts,byteLength:lim.maxBytes+1,materialPositions:24000,invalidBidPositions:true}),'too_large')
    for(const over of [{materialPositions:14001},{structureRows:60001},{supplyPositions:20001}]) {
      assert.equal(estimatVorPublicationError({...counts,...over,invalidBidPositions:true}),'too_many')
    }
    assert.equal(estimatVorPublicationError({...counts,invalidBidPositions:true}),'bid_position_limits')
    // Тот же размер исходной ВОР, что в большом тесте ниже, но каждый ключ
    // уникален. Без второй книги на сотни МБ проверяем реальные агрегаторы.
    const workRows=Array.from({length:6000},(_,i)=>({name:'Работа '+i,unit:'м',volume:1}))
    const materialRows=Array.from({length:24000},(_,i)=>({name:'Материал '+i,unit:'шт',volume:1}))
    const workPositions=buildBidPositions('work',workRows).length
    const materialPositions=buildBidPositions('material',materialRows).length
    const supplyPositions=buildSupplyPositions(materialRows).length
    assert.equal(workPositions+materialPositions,30000)
    assert.equal(estimatVorPublicationError({...counts,workPositions,materialPositions,supplyPositions,structureRows:30002}),'too_many')
  })

  it('пустой действительный состав, включая исключённые позиции, не принимается за поломанную книгу; без материалов работа остаётся', () => {
    const data=sample('removed')
    data.rows=[]
    const empty=createEstimatReleaseSnapshot(data)
    const bytes=buildEstimatVorBook(empty)
    assert.deepEqual(verifyEstimatVorBook(bytes,empty),{empty:true,workRows:0,materialRows:0,workPositions:0,materialPositions:0,publicationError:'empty'})
    assert.equal(readBidFileBytes(bytes).error,'no_positions')
    const wb=read(bytes)
    assert.equal(wb.Sheets['Работы'].A2,undefined)
    assert.equal(wb.Sheets['Материалы'].A2,undefined)
    const broken=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(broken,XLSX.utils.aoa_to_sheet([['не ВОР']]),'ВОР')
    assert.throws(()=>verifyEstimatVorBook(write(broken),empty),failCode('verification_failed'))
    const d=sample('regular')
    d.rows.forEach(r=>{r.materials=[]})
    const worksOnly=createEstimatReleaseSnapshot(d)
    const workBytes=buildEstimatVorBook(worksOnly)
    assert.deepEqual(verifyEstimatVorBook(workBytes,worksOnly),{empty:false,workRows:2,materialRows:0,workPositions:2,materialPositions:0,publicationError:null})
    assert.equal(parseVorFileBytes(workBytes).error,'empty')
  })

  it('неподдерживаемые имена, единицы, символы, длина, точность — безопасный отказ вместо пропуска/искажения', () => {
    const mutate = [
      d=>{d.rows[0].description=' '},
      d=>{d.rows[0].description='Итого СЕКРЕТ'},
      d=>{d.rows[0].description='12345'},
      d=>{d.rows[0].description='!!!'},
      d=>{d.rows[0].materials[0].description='Наименование СЕКРЕТ'},
      d=>{d.rows[0].printed.notes='СЕКРЕТ\r\n'},
      d=>{d.rows[0].printed.notes='СЕКРЕТ_x0041_'},
      d=>{d.rows[0].printed.notes='a'.repeat(32768)},
      d=>{d.rows[0].printed.files=['a'.repeat(20000),'b'.repeat(20000)]},
      d=>{d.rows[0].quantity=1.234567890123456},
      d=>{d.rows[0].quantity=1e-320},
    ]
    for (const apply of mutate) {
      const d=sample('regular'); apply(d)
      assert.throws(()=>buildEstimatVorBook(createEstimatReleaseSnapshot(d)),failCode('unsupported_content'))
    }
    const d=sample('regular')
    d.rows[0].printed.notes='a'.repeat(32767)
    d.rows[0].quantity=0
    d.rows[0].materials[0].quantity=-0.125
    const snap=createEstimatReleaseSnapshot(d)
    assert.equal(verifyEstimatVorBook(buildEstimatVorBook(snap),snap).empty,false)
    assert.throws(()=>createEstimatReleaseSnapshot({...d,vorId:'СЕКРЕТ'}),failCode('invalid_snapshot'))
    assert.throws(()=>releaseSnapshotFromBasis(buildEstimatBasis(d),{...linkOf(d),sourceVorNo:'1'}),failCode('invalid_snapshot'))
    assert.throws(()=>buildEstimatVorBook({rows:[]}),failCode('invalid_snapshot'))
  })

  it('самопроверка ловит не только суммы: изменённый ID, цена, формула с тем же результатом, лист и исходный текст', () => {
    const snapshot=createEstimatReleaseSnapshot(sample('regular')), bytes=buildEstimatVorBook(snapshot)
    const changes=[
      w=>{w.Sheets['Работы'].D2.v+=1},
      w=>{w.Sheets['Материалы'].H2.v=id('b',9000)},
      w=>{w.Sheets['Работы'].E2={t:'n',v:12345}},
      w=>{w.Sheets['Работы'].D2.f='1250.5'},
      w=>{w.Sheets['ВОР'].B1.v='СЕКРЕТ'},
      w=>{w.Sheets['Работы'].B1.v='Нет шапки'},
      w=>{XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([['СЕКРЕТ']]),'Лишний')},
      w=>{w.Workbook.Sheets.find(s=>s.name==='Работы').Hidden=1},
    ]
    for (const change of changes) {
      const w=read(bytes);change(w)
      assert.throws(()=>verifyEstimatVorBook(write(w),snapshot),failCode('verification_failed'))
    }
    assert.throws(()=>verifyEstimatVorBook(new Uint8Array([0x50,0x4b,3,4]),snapshot),failCode('verification_failed'))
    assert.throws(()=>verifyEstimatVorBook(new Uint8Array([1,2,3]),snapshot),failCode('verification_failed'))
    const oversized=new Uint8Array(ESTIMAT_VOR_MAX_BOOK_BYTES+1);oversized.set([0x50,0x4b,3,4])
    assert.throws(()=>verifyEstimatVorBook(oversized,snapshot),failCode('too_large'))
    assert.equal(verifyEstimatVorBook(bytes.buffer,snapshot).empty,false)
  })

  it('нагрузка оценивается до XLSX: штатный бюджет, явные меньшие лимиты и жёсткий потолок', () => {
    const snapshot=createEstimatReleaseSnapshot(sample('regular'))
    const load=estimateEstimatVorBookLoad(snapshot)
    assert.equal(load.workRows,2)
    assert.equal(load.materialRows,3)
    assert.ok(load.cells>0 && load.textBytes>0 && load.rows>0)
    assert.ok(load.estimatedExtraBytes>96*1024*1024)
    assert.ok(load.cells<=ESTIMAT_VOR_DEFAULT_LIMITS.maxCells)
    const bytes=buildEstimatVorBook(snapshot)
    assert.throws(()=>buildEstimatVorBook(snapshot,{limits:{maxCells:load.cells-1}}),failCode('too_large'))
    assert.throws(()=>verifyEstimatVorBook(bytes,snapshot,{limits:{maxRows:load.rows-1}}),failCode('too_large'))
    assert.throws(()=>buildEstimatVorBook(snapshot,{limits:{maxCells:ESTIMAT_VOR_HARD_LIMITS.maxCells+1}}),failCode('too_large'))
    assert.throws(()=>buildEstimatVorBook(snapshot,{limits:{maxCells:NaN}}),failCode('invalid_snapshot'))
  })

  it('синтетические 6000 работ × 4 материала: штатный отказ до XLSX, явный увеличенный бюджет без потерь', () => {
    const data=sample('regular'), template=data.rows[0]
    data.rows=Array.from({length:6000},(_,i)=>{
      const itemId=id('a',i+1000)
      return { ...template,id:itemId,description:'Работа '+(i%40),quantity:1.125,
        printed:{...template.printed,notes:null,files:[],composition:null},
        materials:Array.from({length:4},(_,j)=>({
          ...template.materials[j%2],id:id('b',i*4+j+1000),itemId,description:'Материал '+j,quantity:0.625,
        })) }
    })
    const snap=createEstimatReleaseSnapshot(data)
    const load=estimateEstimatVorBookLoad(snap)
    assert.equal(load.workRows,6000)
    assert.equal(load.materialRows,24000)
    assert.ok(load.estimatedExtraBytes>384*1024*1024)
    assert.throws(()=>buildEstimatVorBook(snap),failCode('too_large'))
    const options={limits:{maxCells:load.cells,maxTextBytes:load.textBytes,maxRows:load.rows}}
    const bytes=buildEstimatVorBook(snap,options)
    assert.ok(bytes.byteLength<=ESTIMAT_VOR_MAX_BOOK_BYTES, 'заполняется штатным кабинетом')
    assert.throws(()=>verifyEstimatVorBook(bytes,snap),failCode('too_large'))
    assert.deepEqual(verifyEstimatVorBook(bytes,snap,options),{empty:false,workRows:6000,materialRows:24000,workPositions:40,materialPositions:4,publicationError:null})
    // Лимит распакованного текста срабатывает до объектов ячеек: одинаковый
    // длинный текст хорошо сжимается, поэтому одной границы ZIP недостаточно.
    const long='x'.repeat(32767)
    const huge={...data,rows:data.rows.slice(0,2200).map(r=>({...r,printed:{...r.printed,notes:long}}))}
    assert.throws(()=>estimateEstimatVorBookLoad(createEstimatReleaseSnapshot(huge)),failCode('too_large'))
  })
})
