// Вкладка «ГПР», окна правки (этап 3в): документы карточки, файлы и договоры реестра. Запись графика — services/gpr.js (семь функций).
// Документ из окна создаётся тем же путём, что во вкладке «Документы» карточки (ObjectDetailPage.handleSubmitDocument): файл
// uploadFile({ ownerType: 'object' }) → строка object_documents с order_number из nextOrderNumber (src/utils/objectDocTree.js) — он сразу
// виден в «Документах». Это два шага «документ → функция графика»: отказ функции документ не отменяет, окно говорит об этом прямо.
// Повторы: перед загрузкой файла считается sha256 (src/api/ospFiles.js) и ищется такой же среди файлов объекта (и при праве «Договоры» —
// его договоров); запасная сверка — имя и размер. Одну строку s3_documents ко второму владельцу не привязываем никогда: удаление документа в карточке
// стирает его файлы и стёрло бы чужой.
import { db } from '../api'
import { HASH_MAX_BYTES, sha256Hex } from '../api/ospFiles'
import { fetchAllRows } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'
import { nextOrderNumber } from '../utils/objectDocTree'
import { fetchObjectDocuments } from './objectDocMd'
import { deleteDocument, uploadFile } from './s3'

export const GPR_SHEET_CATEGORY = 'gpr_sheet'
const FILE_ROW_COLUMNS = 'id, s3_key, file_name, mime_type, size_bytes, owner_type, owner_id, doc_category, sha256'
const FILE_ROW_COLUMNS_NO_SHA = FILE_ROW_COLUMNS.replace(', sha256', '')

function check({ data, error }) {
  if (error) throw error
  return data
}

// Документы карточки со своими файлами (подписанный, редактируемый, .md) — как их читает вкладка «Документы».
export const loadCardDocuments = (objectId) => fetchObjectDocuments(objectId).then((r) => r.rows)

// sha256 файла для поиска повторов; крупнее предела хеширования или при сбое — null (повтор узнаётся по имени и размеру).
export const fileDigest = (file) => (file.size <= HASH_MAX_BYTES ? sha256Hex(file).catch(() => null) : Promise.resolve(null))

// Файлы того же размера у владельцев — кандидаты в повторы (сверку по sha256 и имени делает gprFiles.findDuplicates).
// owners: [{ type: 'object'|'contract', ids: [id] }]. Столбца sha256 ещё нет — читаем без него.
export async function loadSameSizeFiles(owners, size) {
  const out = []
  for (const { type, ids } of owners) {
    for (const part of chunkList(ids)) {
      const query = (columns) => db.from('s3_documents').select(columns).eq('owner_type', type).in('owner_id', part).eq('size_bytes', size).limit(200)
      let res = await query(FILE_ROW_COLUMNS)
      if (res.error?.code === '42703') res = await query(FILE_ROW_COLUMNS_NO_SHA)
      out.push(...(check(res) || []))
    }
  }
  return out
}

// Где ещё используются найденные файлы: листы ГПР и исходники сметы. → { sheetIds, estimateIds } (множества id файлов).
export async function loadFileUseLookups(objectId, fileIds) {
  const sheetIds = new Set()
  for (const part of chunkList(fileIds)) {
    const { data, error } = await db.from('gpr_revision_sheets').select('s3_document_id').in('s3_document_id', part)
    if (!error) for (const r of data || []) sheetIds.add(r.s3_document_id)
  }
  const { data: estimates } = await db.from('kp_estimates').select('kp_s3_document_id, pz_s3_document_id').eq('object_id', objectId)
  const estimateIds = new Set((estimates || []).flatMap((e) => [e.kp_s3_document_id, e.pz_s3_document_id]).filter(Boolean))
  return { sheetIds, estimateIds }
}

// Новый документ карточки: файл → строка object_documents (подписанный файл). Не записалась строка — загруженный файл убирается.
// plan — результат newDocPlan; documents — текущие документы (для order_number). → { id, file: строка s3_documents }.
export async function createCardDocument({ objectId, documents, plan, file, onProgress = null }) {
  const s3 = await uploadFile({ file, ownerType: 'object', ownerId: objectId, onProgress })
  try {
    const { data, error } = await db.from('object_documents').insert([{
      object_id: objectId,
      parent_document_id: plan.parentId,
      document_type: plan.type,
      name: plan.name,
      document_number: plan.number || null,
      document_date: plan.date || null,
      notes: null,
      signed_s3_document_id: s3.id,
      editable_s3_document_id: null,
      order_number: nextOrderNumber(documents, plan.parentId, plan.type),
    }]).select('id').single()
    if (error) throw error
    return { id: data.id, file: s3 }
  } catch (e) {
    await deleteDocument(s3).catch(() => {})
    throw e
  }
}

// Листы прототипа — файлы объекта категории gpr_sheet (без строки в «Документах»). Тот же лист (sha256 и размер) уже есть среди листов ГПР этого объекта, то есть на него
// ссылается gpr_revision_sheets, — берётся существующая строка s3_documents (владелец тот же — объект, категория та же), второй копии не будет; новая редакция из
// того же прототипа листы не множит. Файл gpr_sheet без ссылки не берётся: это может быть загрузка другой сессии, чей вызов ещё идёт, а при её определённом отказе
// файл был бы удалён из-под нашей редакции (у каждой сессии удаляются только её собственные загрузки).
// Не загрузился один — убираются только что загруженные (взятые из объекта не трогаются).
// sheets — [{ page, filename, mime, data }] из разбора либо [{ page, file }] (файлы, выбранные в окне).
// → { sheets: [{ page, s3_document_id }], files: [строки, загруженные сейчас], reused: сколько листов уже было }.
async function findBoundSheet(objectId, file, sha) {
  const candidates = (await loadSameSizeFiles([{ type: 'object', ids: [objectId] }], file.size)).filter((r) => r.doc_category === GPR_SHEET_CATEGORY && r.sha256 === sha)
  if (!candidates.length) return null
  const used = new Set()
  for (const part of chunkList(candidates.map((r) => r.id))) {
    for (const r of check(await db.from('gpr_revision_sheets').select('s3_document_id').eq('object_id', objectId).in('s3_document_id', part)) || []) used.add(r.s3_document_id)
  }
  return candidates.find((r) => used.has(r.id)) || null
}

export async function uploadSheetFiles({ objectId, sheets, onProgress = null }) {
  const uploaded = []
  const out = []
  let reused = 0
  try {
    for (const [i, s] of sheets.entries()) {
      const file = s.file || new File([s.data], s.filename || `Лист ${s.page}.pdf`, { type: s.mime || 'application/octet-stream' })
      onProgress?.({ index: i + 1, total: sheets.length })
      const sha = await fileDigest(file)
      const same = sha ? await findBoundSheet(objectId, file, sha) : null
      if (same) {
        reused += 1
        out.push({ page: s.page, s3_document_id: same.id })
        continue
      }
      const row = await uploadFile({ file, ownerType: 'object', ownerId: objectId, category: GPR_SHEET_CATEGORY })
      uploaded.push(row)
      out.push({ page: s.page, s3_document_id: row.id })
    }
  } catch (e) {
    await removeFiles(uploaded)
    throw e
  }
  return { sheets: out, files: uploaded, reused }
}

// Убрать загруженные файлы (отказ функции графика после загрузки листов): ошибки удаления не мешают.
export const removeFiles = (rows) => Promise.allSettled((rows || []).map((r) => deleteDocument(r)))

// ———— Договоры реестра ————

// Договоры этого объекта для выбора: только подряда (record_type = 'dp'), не удалённые; с названиями подрядчиков.
// → { contracts: [{ id, contract_number, contract_date, counterparty_id }], counterparties: Map(id → название) }.
export async function loadContractChoices(objectId) {
  const contracts = await fetchAllRows((from, to) => db.from('contracts').select('id, contract_number, contract_date, counterparty_id, record_type, object_id, deleted_at')
    .eq('object_id', objectId).eq('record_type', 'dp').is('deleted_at', null)
    .order('contract_date', { ascending: false }).order('id', { ascending: true }).range(from, to))
  const ids = [...new Set(contracts.map((c) => c.counterparty_id).filter(Boolean))]
  const counterparties = new Map()
  for (const part of chunkList(ids)) {
    for (const cp of check(await db.from('counterparties').select('id, name').in('id', part)) || []) counterparties.set(cp.id, cp.name)
  }
  return { contracts, counterparties }
}

// Файлы самого договора реестра (основание договора подряда может быть файлом этого договора). Нет права на файлы договоров — список пуст.
export const loadContractFiles = (contractId) => fetchAllRows((from, to) => db.from('s3_documents').select(FILE_ROW_COLUMNS_NO_SHA)
  .eq('owner_type', 'contract').eq('owner_id', contractId).order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to))

// Новый файл-основание — файлом этого договора (не документом карточки объекта).
export const uploadContractFile = ({ contractId, file, onProgress = null }) => uploadFile({ file, ownerType: 'contract', ownerId: contractId, onProgress })
