// Сервис реестра документов тендера (вкладка «Документы» + блок «Итоговый документ»
// в зоне победителя). Модель зеркалит general_documents:
//   tender_docs        — карточка (наименование + описание + is_final)
//   tender_doc_links   — ссылки карточки
//   s3_documents       — файлы карточки, owner_type='tender', owner_id = tender_docs.id
//
// owner_id здесь — id КАРТОЧКИ, а не тендера, поэтому файлы карточек не пересекаются с
// VOR/пакетными файлами тендера (owner_id = tenders.id). Отдельный owner_type и правка
// edge-функции s3-presign не нужны.
import { db } from '../api'
import { deleteDocument } from './s3'

const OWNER_TYPE = 'tender'

// Подтягиваем файлы из s3_documents для набора карточек и группируем по owner_id (=id карточки).
async function attachFiles(docs) {
  const ids = (docs || []).map((d) => d.id)
  if (!ids.length) return docs.map((d) => ({ ...d, links: sortLinks(d), files: [] }))
  const { data: files, error } = await db
    .from('s3_documents')
    .select('id, owner_id, s3_key, file_name, size_bytes, created_at, uploaded_by_name, doc_category')
    .eq('owner_type', OWNER_TYPE)
    .in('owner_id', ids)
    .order('created_at', { ascending: true })
  if (error) throw error
  const byDoc = (files || []).reduce((acc, f) => {
    (acc[f.owner_id] = acc[f.owner_id] || []).push(f)
    return acc
  }, {})
  return docs.map((d) => ({ ...d, links: sortLinks(d), files: byDoc[d.id] || [] }))
}

function sortLinks(d) {
  return [...(d.tender_doc_links || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
}

// Ответ базы «столбца раздела нет» (миграция 20270314_tender_docs_section не применена): чтение — 42703, запись — PGRST204.
export const isMissingSectionColumn = (err) => (err?.code === '42703' || err?.code === 'PGRST204')
  && /section/.test(String(err?.message || ''))
// База не знает значения раздела (20270412 не применена, прежний портал): запись раздела «Прочие документы» анализа — отказ CHECK.
export const isRejectedSection = (err) => err?.code === '23514' && /tender_docs_section_check/.test(String(err?.message || ''))

// Карточки документов тендера (итоговая — первой), с ссылками и файлами.
// opts.section: не задан — все карточки; 'tz' | 'schedule' | 'bsm' | 'analysis' — карточки раздела; null — «Прочие» (section IS NULL; итоговая
// карточка раздела не имеет, поэтому она здесь). Без столбца раздела (миграции нет): для раздела — пусто и sectionsSupported: false,
// для «Прочих» — все карточки (раздела у них нет). sectionsSupported: true — база отдала раздел, null — выборка без раздела.
export async function loadTenderDocs(tenderId, { section } = {}) {
  let query = db
    .from('tender_docs')
    .select('*, tender_doc_links(*)')
    .eq('tender_id', tenderId)
  if (section === null) query = query.is('section', null)
  else if (typeof section === 'string') query = query.eq('section', section)
  const { data, error } = await query
    .order('is_final', { ascending: false })
    .order('sort_order', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
  if (error) {
    if (section !== undefined && isMissingSectionColumn(error)) {
      if (section !== null) return { docs: [], sectionsSupported: false }
      return { docs: (await loadTenderDocs(tenderId)).docs, sectionsSupported: false }
    }
    throw error
  }
  return { docs: await attachFiles(data || []), sectionsSupported: section === undefined ? null : true }
}

export async function fetchTenderDocs(tenderId, opts) {
  return (await loadTenderDocs(tenderId, opts)).docs
}

// Лёгкая выборка для экрана тендера — разделы карточек и признак итоговой (без ссылок и файлов): сводка «Тендерного пакета»
// (слова ТЗ / График / БСМ), счётчики подвкладок и «Прочие документы тендера (N)». Одна короткая выборка на открытие, перечитывается
// после правок документов. Без столбца раздела — прежняя выборка (id, is_final) и sectionsSupported: false.
export async function fetchTenderDocsBrief(tenderId) {
  const read = (cols) => db.from('tender_docs').select(cols).eq('tender_id', tenderId).order('id', { ascending: true })
  const first = await read('id, section, is_final')
  if (!first.error) return { rows: first.data || [], sectionsSupported: true }
  if (!isMissingSectionColumn(first.error)) throw first.error
  const legacy = await read('id, is_final')
  if (legacy.error) throw legacy.error
  return { rows: legacy.data || [], sectionsSupported: false }
}

// Итоговая карточка (is_final) с ссылками и файлами, либо null.
export async function fetchTenderFinalDoc(tenderId) {
  const { data, error } = await db
    .from('tender_docs')
    .select('*, tender_doc_links(*)')
    .eq('tender_id', tenderId)
    .eq('is_final', true)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  const [withFiles] = await attachFiles([data])
  return withFiles
}

// Get-or-create итоговой карточки (для загрузки итогового документа из зоны победителя).
export async function ensureTenderFinalDoc(tenderId, { userId = null, userName = null } = {}) {
  const existing = await fetchTenderFinalDoc(tenderId)
  if (existing) return existing
  const { data, error } = await db
    .from('tender_docs')
    .insert({
      tender_id: tenderId,
      title: 'Итоговый документ (решение о выборе подрядчика)',
      is_final: true,
      created_by: userId,
      created_by_name: userName,
      updated_by: userId,
      updated_by_name: userName,
    })
    .select('*')
    .single()
  if (error) throw error
  return { ...data, links: [], files: [] }
}

// Удаление карточки: сначала файлы из S3 (иначе останутся orphan), затем запись
// (ссылки удалятся каскадом).
export async function deleteTenderDoc(doc) {
  for (const f of (doc.files || [])) {
    await deleteDocument(f)
  }
  const { error } = await db.from('tender_docs').delete().eq('id', doc.id)
  if (error) throw error
}
