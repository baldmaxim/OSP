// Версии вкладки «ВОР» в браузере без браузера (миграция 20270317_tender_estimate_versions): помощники src/utils/tenderEstimateVersions.js
// и сервис src/services/tenderEstimate.js на поддельной базе (esbuild подменяет src/api). Проверяем:
//   • текущая версия ВОР по загруженным строкам (прежние версии и строки без ВОР), состав для функции замены (только её поля);
//   • разбор ошибок: функции нет, ВОР уже изменили, прямая запись запрещена, нет права, состав отвергнут, сессия;
//   • оба порядка выкладки: функция есть — пишет только она (ни удаления, ни вставки строк); функции нет — прежняя запись (удалить +
//     вставить порциями по 500, подстраховки прежних миграций); прежняя запись на базе с миграцией — отказ сторожа, вставки нет;
//     «ВОР уже изменили» — без прежней записи;
//   • итог для человека.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import {
  ESTIMATE_DEFAULT_NAME, classifyEstimateError, currentEstimateDocs, currentEstimateVersionId, estimateDocName, editorEstimateBasis, estimateReplaceRows,
  isCurrentEstimateRow,
} from '../../src/utils/tenderEstimateVersions.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('Версии ВОР: помощники', () => {
  const rows = [
    { id: 1, estimate_name: 'ОВ', version_id: 'v1', superseded_at: '2026-12-01T10:00:00Z' },
    { id: 2, estimate_name: 'ОВ', version_id: 'v2', superseded_at: null },
    { id: 3, estimate_name: null, version_id: 'v3', superseded_at: null },
    { id: 4, estimate_name: 'ВК', version_id: 'v4', superseded_at: null },
    { id: 5, estimate_name: '', version_id: 'v3', superseded_at: null },
  ]

  it('текущая строка — без отметки; до миграции (нет столбцов) — все текущие', () => {
    assert.deepEqual(rows.filter(isCurrentEstimateRow).map((r) => r.id), [2, 3, 4, 5])
    assert.equal(isCurrentEstimateRow({ id: 9, estimate_name: 'ОВ' }), true)
  })

  it('ВОР строки: без названия — «Основная смета», как в интерфейсе и в базе', () => {
    assert.equal(ESTIMATE_DEFAULT_NAME, 'Основная смета')
    assert.deepEqual(rows.map(estimateDocName), ['ОВ', 'ОВ', 'Основная смета', 'ВК', 'Основная смета'])
  })

  it('текущая версия ВОР — по текущим строкам; прежние версии не считаются; ВОР нет или миграции нет — null', () => {
    assert.equal(currentEstimateVersionId(rows, 'ОВ'), 'v2')
    assert.equal(currentEstimateVersionId(rows, 'Основная смета'), 'v3')
    assert.equal(currentEstimateVersionId(rows, 'Нет такого'), null)
    assert.equal(currentEstimateVersionId([{ estimate_name: 'ОВ' }], 'ОВ'), null, 'до миграции version_id нет')
    assert.equal(currentEstimateVersionId([rows[0]], 'ОВ'), null, 'есть только прежняя версия')
    assert.equal(currentEstimateVersionId(null, 'ОВ'), null)
  })

  it('текущие ВОР тендера — по одному, в порядке появления', () => {
    assert.deepEqual(currentEstimateDocs(rows), [
      { name: 'ОВ', versionId: 'v2' }, { name: 'Основная смета', versionId: 'v3' }, { name: 'ВК', versionId: 'v4' }])
    assert.deepEqual(currentEstimateDocs([{ estimate_name: 'ОВ' }]), [{ name: 'ОВ', versionId: null }])
  })

  it('состав для функции замены — только её поля; пропущенное — null; тендер, ВОР, версию и id не передаём', () => {
    const out = estimateReplaceRows([{ row_number: 1, cost_name: 'А', id: 'x', tender_id: 't', estimate_name: 'ОВ', version_id: 'v', is_section: true }])
    assert.deepEqual(out, [{ row_number: 1, code: null, cost_type: null, cost_name: 'А', calculation_note: null, unit: null, work_volume: null,
      material_consumption: null, is_section: true, original_row_number: null, outline_level: null }])
    assert.deepEqual(estimateReplaceRows(null), [])
  })

  it('разбор ошибок', () => {
    const kind = (e) => classifyEstimateError(e)?.kind
    assert.equal(kind({ code: 'PGRST202', message: 'Could not find the function public.tender_estimate_replace in the schema cache' }), 'missing')
    assert.equal(kind({ code: '42883', message: 'function public.tender_estimate_replace(...) does not exist' }), 'missing')
    assert.equal(kind({ code: '40001', hint: 'expected_version', message: 'tender_estimate_stale: ВОР «ОВ» уже изменили — обновите страницу' }), 'conflict')
    assert.equal(kind({ code: '42501', hint: 'tender_estimate_replace', message: 'tender_estimate_locked: строки ВОР удаляются только заменой' }), 'locked')
    assert.equal(kind({ code: '42501', message: 'tender_estimate_forbidden: менять ВОР может только сотрудник с правкой раздела «Тендеры»' }), 'forbidden')
    assert.equal(kind({ code: '42501', message: 'permission denied: tender_estimate_items (insert)', status: 403 }), 'forbidden')
    assert.equal(kind({ status: 401, message: 'JWT expired' }), 'auth')
    assert.equal(kind({ code: '40001', message: 'could not serialize access' }), 'error', '40001 без подсказки — не «уже изменили»')
    const invalid = classifyEstimateError({ code: '22023', message: 'tender_estimate_rows: номера строк ВОР повторяются' })
    assert.deepEqual(invalid, { kind: 'invalid', message: 'номера строк ВОР повторяются' })
    assert.equal(kind({ code: '22001', message: 'value too long for type character varying(50)' }), 'invalid')
    assert.equal(classifyEstimateError(null), null)
    assert.match(classifyEstimateError({ code: '40001', hint: 'expected_version' }).message, /обновите страницу/)
  })
})

// ── Сервис на поддельной базе ─────────────────────────────────────────────────────────────────────────
function fakeDb() {
  const calls = []
  const state = { read:()=>({data:[],error:null,count:0}), rpc: () => ({ data: null, error: null }), del: () => ({ error: null }), insert: () => ({ error: null }) }
  const db = {
    rpc: async (name, args) => { calls.push({ op: 'rpc', name, args }); return state.rpc(name, args) },
    from: (table) => ({
      select:(cols)=>{const filters=[];const q={eq:(c,v)=>{filters.push(['eq',c,v]);return q},order:()=>q,is:(c,v)=>{filters.push(['is',c,v]);return q},in:(c,v)=>{filters.push(['in',c,v]);return q},range:async(from,to)=>{calls.push({op:'select',table});const r=state.read(table,cols);return {...r,data:r.data?.slice(from,to+1),count:r.error?null:r.data?.length}},then:(resolve,reject)=>{calls.push({op:'select',table,cols,filters});return Promise.resolve(state.read(table,cols)).then(resolve,reject)}};return q},
      delete: () => {
        const filters = []
        const q = {
          eq: (col, val) => { filters.push([col, val]); return q },
          then: (resolve, reject) => { calls.push({ op: 'delete', table, filters }); return Promise.resolve(state.del(filters)).then(resolve, reject) },
        }
        return q
      },
      insert: async (chunk) => { calls.push({ op: 'insert', table, chunk }); return state.insert(chunk) },
    }),
  }
  return { db, calls, state }
}

describe('Версии ВОР: сервис записи (поддельная база)', () => {
  let svc
  let dir
  const fake = fakeDb()
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-estimate-svc-'))
    const out = path.join(dir, 'svc.mjs')
    await build({
      entryPoints: [path.join(REPO, 'src', 'services', 'tenderEstimate.js')],
      bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
      plugins: [{
        name: 'fake-api',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'fake-api', namespace: 'fake' }))
          b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: 'export const db = globalThis.__estimateFakeDb', loader: 'js' }))
        },
      }],
    })
    globalThis.__estimateFakeDb = fake.db
    svc = await import(pathToFileURL(out).href)
  })
  after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const reset = () => {
    fake.calls.length = 0
    fake.state.read=()=>({data:[],error:null})
    fake.state.rpc = () => ({ data: null, error: null })
    fake.state.del = () => ({ error: null })
    fake.state.insert = () => ({ error: null })
  }
  const parsed = (n) => Array.from({ length: n }, (_, i) => ({ row_number: i + 1, cost_name: `Позиция ${i + 1}`, unit: 'м2', work_volume: i, outline_level: 1, original_row_number: String(i + 1) }))

  it('снимок редактора включает пустую редакцию; изменение между метаданными и строками повторяет чтение',async()=>{
    reset()
    const meta=[{id:'va',estimate_name:'А',seq:2,rows_count:0,superseded_at:null},{id:'vb',estimate_name:'Б',seq:3,rows_count:1,superseded_at:null}]
    const rows=[{id:'r',estimate_name:'Б',version_id:'vb',superseded_at:null}]
    assert.deepEqual(editorEstimateBasis(rows,meta,meta).map(v=>[v.name,v.versionId,v.rowsCount]),[['А','va',0],['Б','vb',1]])
    assert.equal(editorEstimateBasis(rows,meta,[...meta.slice(1)]),null)
    let n=0
    fake.state.read=table=>({data:table==='tender_estimate_versions'?(n++===0?[{...meta[0],id:'old'},meta[1]]:meta):rows,error:null})
    const snapshot=await svc.loadEditorEstimateSnapshot('t1')
    assert.equal(snapshot.versioned,true);assert.equal(snapshot.docs[0].versionId,'va');assert.equal(n,4)
  })
  it('отсутствие таблицы доказано дважды; версия или запрет доступа исключают legacy',async()=>{
    reset()
    const missing={code:'42P01',message:'relation tender_estimate_versions does not exist'}
    fake.state.read=(table,cols)=>table==='tender_estimate_versions'?{data:null,error:missing}:cols==='version_id, superseded_at'?{data:null,error:{code:'42703',message:'column version_id does not exist'}}:{data:[{id:'r',estimate_name:'А'}],error:null}
    assert.equal((await svc.loadEditorEstimateSnapshot('t1')).versioned,false)
    fake.state.read=table=>table==='tender_estimate_versions'?{data:null,error:missing}:{data:[],error:null}
    await assert.rejects(svc.loadEditorEstimateSnapshot('t1'),/метаданные/,'нулевые строки не доказывают отсутствие столбцов')
    fake.state.read=table=>table==='tender_estimate_versions'?{data:null,error:missing}:{data:[{id:'r',estimate_name:'А',version_id:'v',superseded_at:null}],error:null}
    await assert.rejects(svc.loadEditorEstimateSnapshot('t1'),/метаданные/)
    fake.state.read=()=>({data:null,error:{code:'42501',message:'permission denied'}})
    await assert.rejects(svc.loadEditorEstimateSnapshot('t1'),{code:'42501'})
    fake.state.rpc=()=>({data:null,error:{code:'PGRST202',message:'Could not find the function public.tender_estimate_replace'}})
    fake.calls.length=0
    await assert.rejects(svc.replaceTenderEstimate({tenderId:'t1',estimateName:'А',rows:[],expectedVersion:null,versioned:true}),e=>e.kind==='missing')
    assert.deepEqual(fake.calls.map(c=>c.op),['rpc'])
  })

  it('функция есть: пишет только она — тендер, ВОР, состав и видимая версия; строк напрямую не трогаем', async () => {
    reset()
    const answer = { version_id: 'v9', seq: 2, rows: 3, previous_version_id: 'v1', previous_seq: 1, previous_kept: true, kp_counterparties: 2 }
    fake.state.rpc = () => ({ data: answer, error: null })
    const res = await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(3), expectedVersion: 'v1' })
    assert.deepEqual(res, answer)
    assert.deepEqual(fake.calls.map((c) => c.op), ['rpc'])
    const { name, args } = fake.calls[0]
    assert.equal(name, 'tender_estimate_replace')
    assert.deepEqual(Object.keys(args), ['p_tender', 'p_estimate_name', 'p_rows', 'p_expected_version'])
    assert.deepEqual([args.p_tender, args.p_estimate_name, args.p_expected_version, args.p_rows.length], ['t1', 'ОВ', 'v1', 3])
    assert.deepEqual(args.p_rows[0], estimateReplaceRows(parsed(1))[0])
    // У нового ВОР видимой версии нет — null, а не undefined (функция сравнивает с текущей).
    await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'Новый', rows: parsed(1) })
    assert.equal(fake.calls[1].args.p_expected_version, null)
  })

  it('файл ВОР (импорт из «Файлов ВОР»): p_document — id вложения; без файла ключа нет', async () => {
    reset()
    const answer = { version_id: 'v1', seq: 1, rows: 2, previous_version_id: null, previous_seq: null, previous_kept: false, kp_counterparties: 0 }
    fake.state.rpc = () => ({ data: answer, error: null })
    await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(2), expectedVersion: null, documentId: 'doc-7' })
    assert.deepEqual(Object.keys(fake.calls[0].args), ['p_tender', 'p_estimate_name', 'p_rows', 'p_expected_version', 'p_document'])
    assert.equal(fake.calls[0].args.p_document, 'doc-7')
    await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(2), expectedVersion: null, documentId: null })
    await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(2), expectedVersion: null })
    assert.ok(!('p_document' in fake.calls[1].args) && !('p_document' in fake.calls[2].args), 'файл с компьютера — прежний вызов, без p_document')
  })

  it('функция прежней сигнатуры (без p_document): повтор без файла — состав записан; другие отказы не повторяются', async () => {
    reset()
    const answer = { version_id: 'v1', seq: 1, rows: 1, previous_version_id: null, previous_seq: null, previous_kept: false, kp_counterparties: 0 }
    fake.state.rpc = (name, args) => ('p_document' in args
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.tender_estimate_replace(p_document, ...) in the schema cache' } }
      : { data: answer, error: null })
    const res = await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(1), expectedVersion: null, documentId: 'doc-7' })
    assert.deepEqual(res, answer)
    assert.deepEqual(fake.calls.map((c) => 'p_document' in c.args), [true, false])
    // Файл чужого тендера и прочие отказы базы — без повтора: человек видит причину.
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: '22023', message: 'tender_estimate_document: файл ВОР — не этого тендера' } })
    await assert.rejects(svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(1), expectedVersion: null, documentId: 'doc-x' }),
      (e) => e.kind === 'invalid' && /не этого тендера/.test(e.message))
    assert.equal(fake.calls.length, 1)
  })

  it('ВОР книги: названия текущих ВОР, загруженных из файлов группы; нет таблицы или столбца — пусто, прочие ошибки — наверх', async () => {
    reset()
    fake.state.read = () => ({ data: [{ estimate_name: 'Корпус 1' }, { estimate_name: 'Корпус 1' }, { estimate_name: 'ОВ' }], error: null })
    assert.deepEqual(await svc.findCurrentEstimateNamesByDocuments('t1', ['d1', 'd2', 'd1', null]), ['Корпус 1', 'ОВ'])
    const q = fake.calls.find((c) => c.table === 'tender_estimate_versions')
    assert.equal(q.cols, 'estimate_name')
    assert.deepEqual(q.filters, [['eq', 'tender_id', 't1'], ['is', 'superseded_at', null], ['in', 's3_document_id', ['d1', 'd2']]],
      'только текущие версии этого тендера, файлы без повторов и пустых')
    fake.calls.length = 0
    assert.deepEqual(await svc.findCurrentEstimateNamesByDocuments('t1', []), [])
    assert.equal(fake.calls.length, 0, 'без файлов запроса нет')
    for (const code of ['42P01', 'PGRST205', '42703', 'PGRST204']) {
      fake.state.read = () => ({ data: null, error: { code, message: 'нет таблицы или столбца' } })
      assert.deepEqual(await svc.findCurrentEstimateNamesByDocuments('t1', ['d1']), [], code)
    }
    fake.state.read = () => ({ data: null, error: { code: '57014', message: 'timeout' } })
    await assert.rejects(svc.findCurrentEstimateNamesByDocuments('t1', ['d1']), { code: '57014' })
  })

  it('«ВОР уже изменили» — отказ conflict без прежней записи', async () => {
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: '40001', hint: 'expected_version', message: 'tender_estimate_stale: ВОР «ОВ» уже изменили — обновите страницу' } })
    await assert.rejects(svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(2), expectedVersion: 'v0' }),
      (e) => e.kind === 'conflict' && /обновите страницу/.test(e.message))
    assert.deepEqual(fake.calls.map((c) => c.op), ['rpc'])
  })

  it('нет права — отказ forbidden, без прежней записи', async () => {
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: '42501', message: 'permission denied: function tender_estimate_replace', status: 403 } })
    await assert.rejects(svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: [], expectedVersion: 'v1' }), (e) => e.kind === 'forbidden')
    assert.deepEqual(fake.calls.map((c) => c.op), ['rpc'])
  })

  it('функции нет (база до миграции): прежняя запись — удалить строки этого ВОР и вставить порциями по 500', async () => {
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.tender_estimate_replace' } })
    const res = await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(1201), expectedVersion: null, versioned: false })
    assert.deepEqual(res, { legacy: true, rows: 1201 })
    assert.deepEqual(fake.calls.map((c) => c.op), ['rpc', 'delete', 'insert', 'insert', 'insert'])
    assert.deepEqual(fake.calls[1].filters, [['tender_id', 't1'], ['estimate_name', 'ОВ']])
    assert.deepEqual(fake.calls.slice(2).map((c) => c.chunk.length), [500, 500, 201])
    assert.deepEqual([fake.calls[2].chunk[0].tender_id, fake.calls[2].chunk[0].estimate_name], ['t1', 'ОВ'])
    // «Удалить ВОР» по-старому — только удаление.
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: '42883', message: 'function public.tender_estimate_replace does not exist' } })
    assert.deepEqual(await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: [], versioned: false }), { legacy: true, rows: 0 })
    assert.deepEqual(fake.calls.map((c) => c.op), ['rpc', 'delete'])
  })

  it('прежняя запись: подстраховки миграций outline_level и original_row_number varchar(20) — как раньше', async () => {
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: 'PGRST202', message: 'no function' } })
    let n = 0
    fake.state.insert = (chunk) => {
      n += 1
      if (n === 1) return { error: { message: 'column "outline_level" of relation "tender_estimate_items" does not exist' } }
      if (n === 2) return { error: { message: 'value too long for type character varying(20)' } }
      return { error: null }
    }
    const rows = parsed(2).map((r) => ({ ...r, original_row_number: '10.03Б.02.01.07.01.01.' }))
    await svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows, versioned: false })
    const inserts = fake.calls.filter((c) => c.op === 'insert')
    assert.equal(inserts.length, 3)
    assert.ok('outline_level' in inserts[0].chunk[0])
    assert.ok(!('outline_level' in inserts[1].chunk[0]), 'без outline_level')
    assert.equal(inserts[2].chunk[0].original_row_number.length, 20, 'обрезано до 20 знаков')
  })

  it('прежняя запись на базе с миграцией (старый API без функции в списке шлюза): отказ сторожа на удалении — locked, вставки нет', async () => {
    reset()
    fake.state.rpc = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.tender_estimate_replace in the schema cache' } })
    fake.state.del = () => ({ error: { code: '42501', hint: 'tender_estimate_replace', message: 'tender_estimate_locked: строки ВОР удаляются только заменой или удалением ВОР целиком — обновите страницу' } })
    await assert.rejects(svc.replaceTenderEstimate({ tenderId: 't1', estimateName: 'ОВ', rows: parsed(3), versioned: false }),
      (e) => e.kind === 'locked' && /обновите страницу/.test(e.message))
    assert.deepEqual(fake.calls.map((c) => c.op), ['rpc', 'delete'])
  })

  it('итог для человека: новая версия, замена, прежняя версия с КП, удаление, прежняя запись', () => {
    assert.equal(svc.replaceSummary('ОВ', { version_id: 'v', seq: 1, rows: 3, previous_kept: false }), 'ВОР «ОВ» сохранён: 3 позиций.')
    assert.equal(svc.replaceSummary('ОВ', { version_id: 'v', seq: 2, rows: 3, previous_kept: true, previous_seq: 1, kp_counterparties: 2 }),
      'ВОР «ОВ» сохранён: 3 позиций, версия 2. Версия 1 сохранена: на неё есть КП (организаций: 2).')
    assert.equal(svc.replaceSummary('ОВ', { version_id: null, rows: 0, previous_kept: true, previous_seq: 2, kp_counterparties: 1 }),
      'ВОР «ОВ» удалён. Версия 2 сохранена: на неё есть КП (организаций: 1).')
    assert.equal(svc.replaceSummary('ОВ', { version_id: null, rows: 0, previous_kept: false }), 'ВОР «ОВ» удалён.')
    assert.equal(svc.replaceSummary('ОВ', { legacy: true, rows: 5 }), 'ВОР «ОВ» сохранён: 5 позиций')
    assert.equal(svc.replaceSummary('ОВ', { legacy: true, rows: 0 }), 'ВОР «ОВ» удалён')
  })
})
