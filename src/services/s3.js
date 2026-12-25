// Frontend-сервис для работы с S3 через Edge Function `s3-presign` (task 277).
// Frontend никогда не получает access_key/secret — только presigned URL-ы.
// С флагом ospApiFilesV2 — через свой API osp-api с ключом операции (src/api/ospFiles.js): повтор не
// создаёт второй документ, удаление — сначала строка, затем объект. Путь выбирается один раз, в начале
// операции; без флага всё как прежде.
import { db, auth, invokeFunction, filesViaOspApi, ospFiles, requestBidVorFile, putToStorage, requestContractTemplate } from '../api'
import { chunkList } from '../utils/inChunks'
import { generateUUID } from '../utils/uuid'

const FUNCTION_NAME = 's3-presign'

export async function unwrapFunction({ data, error }) {
  if (error) {
    // supabase-js оборачивает non-2xx ответ в FunctionsHttpError, у которого message —
    // общий («non-2xx status code»). Достаём реальную причину из тела ответа функции
    // (например «Unsupported owner_type: general_document»), чтобы UI показал точную ошибку.
    let detail = ''
    try {
      const ctx = error.context
      if (ctx && typeof ctx.clone === 'function') {
        const body = await ctx.clone().json().catch(() => null)
        detail = body?.error || ''
      }
    } catch { /* тело недоступно или не JSON */ }
    throw new Error(detail || error.message || 'Ошибка запроса presigned URL')
  }
  if (data?.error) throw new Error(data.error)
  return data
}

async function invokePresign(action, payload) {
  return unwrapFunction(await invokeFunction(FUNCTION_NAME, {
    body: { action, ...payload }
  }))
}

// Файл ВОР подрядчику (миграция 20261226) → { presigned_url, file_name }: у учётки с регистрации нет ключа файла, только его id.
export async function requestVorFileUrl(fileId) {
  return unwrapFunction(await requestBidVorFile(fileId))
}

// Файл по выданной маршрутом ссылке → { bytes, name }: name — настоящее имя из ответа сервера (для архивов: в списке его может не быть).
async function fetchSigned({ presigned_url, file_name }) {
  const res = await fetch(presigned_url)
  if (!res.ok) throw new Error(res.status === 404 ? 'файла нет в хранилище' : `хранилище ответило ${res.status}`)
  return { bytes: new Uint8Array(await res.arrayBuffer()), name: file_name || null }
}

// Файл ВОР по id — для архивов у учётки с регистрации (ключа файла у неё нет; доступ проверяет тот же маршрут). У ведомости .xls / .xlsm
// настоящее расширение знает только ответ маршрута: список (bid_positions) отдаёт название без него.
export const fetchVorFile = async (fileId) => fetchSigned(await requestVorFileUrl(fileId))
// Только байты — «Скачать все ВОР» рабочего места расценки.
export const fetchVorFileBytes = async (fileId) => (await fetchVorFile(fileId)).bytes

// Маршрута на сервере нет: «Шаблона нет» (404), сервер без него (404) и прежний портал без своего API (404 / 405 или страница портала
// вместо ответа).
function routeAbsent(error) {
  const res = error?.context
  if (res?.status === 404 || res?.status === 405) return true
  return res?.status === 200 && /text\/html/i.test(res.headers?.get('content-type') || '')
}

// «Шаблон договора подряда» в пакете тендера (миграция 20270414). Имя и размер для строки списка → { file_name, size_bytes } или
// null — шаблона для этой организации нет (или нет самого маршрута). Любой другой отказ (429, 500, сеть, предел ожидания) — исключение:
// «не узнали» — не то же, что «нет», иначе пакет и архив молча вышли бы без шаблона.
export async function fetchContractTemplateInfo(tenderId) {
  const answer = await requestContractTemplate(tenderId, true)
  if (answer.error && routeAbsent(answer.error)) return null
  const data = await unwrapFunction(answer)
  return data?.file_name ? data : null
}

export async function requestContractTemplateUrl(tenderId) {
  return unwrapFunction(await requestContractTemplate(tenderId))
}

// Файл шаблона → { bytes, name } — для «Скачать все документы» в пакете.
export const fetchContractTemplateFile = async (tenderId) => fetchSigned(await requestContractTemplateUrl(tenderId))

export async function requestUploadUrl({ ownerType, ownerId, fileName, mimeType }) {
  return invokePresign('upload', {
    owner_type: ownerType,
    owner_id: ownerId,
    file_name: fileName,
    mime_type: mimeType || 'application/octet-stream'
  })
}

// requestDownloadUrl(s3Key) — presigned GET для превью (inline).
// requestDownloadUrl(s3Key, { fileName, download: true }) — для СКАЧИВАНИЯ: сервер
// проставит Content-Disposition с оригинальным именем (иначе браузер сохраняет файл
// под именем S3-ключа с uuid-префиксом, т.к. cross-origin игнорирует a.download).
// Кнопке «Скачать» ссылка сама не нужна — downloadS3File (components/FileDownload.jsx) качает, не уходя со страницы.
export async function requestDownloadUrl(s3Key, { fileName = null, download = false } = {}) {
  if (filesViaOspApi()) return ospFiles.downloadUrl(s3Key, { fileName, download })
  return invokePresign('download', {
    s3_key: s3Key,
    ...(download ? { download: true } : {}),
    ...(fileName ? { file_name: fileName } : {}),
  })
}

// Байты файла — для сборки архива в браузере («Скачать всё» у участников тендера).
export async function fetchFileBytes(s3Key) {
  const { presigned_url } = await requestDownloadUrl(s3Key)
  const res = await fetch(presigned_url)
  if (!res.ok) throw new Error(`хранилище ответило ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

// Через osp-api удаляет и строку s3_documents (сначала её), и объект — строки без файла не остаётся.
export async function deleteS3Object(s3Key) {
  if (filesViaOspApi()) return ospFiles.remove(s3Key)
  return invokePresign('delete', { s3_key: s3Key })
}

// Полный сценарий загрузки: presigned PUT в S3 + INSERT в s3_documents.
// Возвращает созданную запись. Если PUT упал, запись в БД не создаётся.
// `category` (task 370) — опциональная категория документа (например 'final').
// Если не передана, в БД пишется default 'general'.
// folderDate ('YYYY-MM-DD') — папка с датой в списке с dateFolders (s3_documents.folder_date, миграция 20270220); без неё файл
// лежит в папке дня загрузки. onProgress({ stage, loaded, total }) — ход загрузки для кнопки (src/api/ospFiles.js).
// versionOf — id файла того же списка: новая версия этого файла (s3_documents.version_group_id, миграция 20270307; только списки
// с версиями — src/utils/docVersions.js).
export async function uploadFile({ file, ownerType, ownerId, notes = null, category = null, folderDate = null, versionOf = null, onProgress = null }) {
  if (filesViaOspApi()) return ospFiles.upload({ file, ownerType, ownerId, notes, category, folderDate, versionOf, onProgress })
  const mimeType = file.type || 'application/octet-stream'
  onProgress?.({ stage: 'prepare', loaded: 0, total: file.size })
  // Прежний портал: группа версий — до загрузки, чтобы не оставить файл в хранилище без строки.
  const versionGroup = versionOf ? await legacyVersionGroup(versionOf) : null

  const { s3_key, presigned_url } = await requestUploadUrl({
    ownerType,
    ownerId,
    fileName: file.name,
    mimeType
  })

  // Отправка — с ходом и сторожем (встала на 90 с — ошибка, а не вечное «Загрузка…»).
  const putResp = await putToStorage(presigned_url, {
    body: file,
    contentType: mimeType,
    onProgress: (loaded) => onProgress?.({ stage: 'send', loaded, total: file.size }),
  })
  if (!putResp.ok) {
    throw new Error(`S3 PUT не удался (${putResp.status} ${putResp.statusText})`)
  }

  // Снимок имени загрузившего — чтобы в UI не делать join каждый раз.
  let uploaded_by = null
  let uploaded_by_name = null
  try {
    const { data: { user } } = await auth.getUser()
    uploaded_by = user?.id || null
    if (user) {
      const { data: profile } = await db
        .from('user_roles')
        .select('full_name')
        .eq('user_id', user.id)
        .maybeSingle()
      uploaded_by_name = profile?.full_name || null
    }
  } catch { /* без user — оставим null */ }

  onProgress?.({ stage: 'save', loaded: file.size, total: file.size })
  const { data, error } = await db
    .from('s3_documents')
    .insert({
      owner_type: ownerType,
      owner_id: ownerId,
      s3_key,
      file_name: file.name,
      mime_type: mimeType,
      size_bytes: file.size,
      notes,
      ...(category ? { doc_category: category } : {}),
      ...(folderDate ? { folder_date: folderDate } : {}),
      ...(versionGroup ? { version_group_id: versionGroup } : {}),
      uploaded_by,
      uploaded_by_name
    })
    .select('*')
    .single()
  if (error) {
    // Откат: пробуем удалить уже загруженный объект, чтобы не оставлять «сирот».
    try { await invokePresign('delete', { s3_key }) } catch { /* лучшее усилие */ }
    throw error
  }
  return data
}

// Удаление: сначала из S3, потом из БД. Если S3 упал — DB-запись не трогаем,
// чтобы её можно было повторно удалить. Через osp-api — одним запросом (строка, затем объект).
export async function deleteDocument(doc) {
  if (filesViaOspApi()) {
    await ospFiles.remove(doc.s3_key)
    return
  }
  await invokePresign('delete', { s3_key: doc.s3_key })
  const { error } = await db.from('s3_documents').delete().eq('id', doc.id)
  if (error) throw error
}

// Строки распознанного документа поставщика при файле расценки снабжения. Новый портал — только через osp-api (прямая правка
// строк s3_documents через шлюз закрыта); прежний — как раньше, правкой строки под правилом сотрудника.
export async function saveSupplyDocNotesRow(id, notes, { onlyIf } = {}) {
  if (filesViaOspApi()) {
    await ospFiles.supplyNotes(id, notes, onlyIf)
    return
  }
  let q = db.from('s3_documents').update({ notes }).eq('id', id)
  if (onlyIf === null) q = q.is('notes', null)
  else if (onlyIf !== undefined) q = q.eq('notes', onlyIf)
  const { error } = await q
  if (error) throw error
}

// Новое имя файла (окно просмотра): только подпись в строке, объект в хранилище и его ключ прежние. Ответ — строка
// s3_documents. Через osp-api право — как у удаления; иначе (прежний портал) — правило сотрудника по строкам.
export async function renameDocument(doc, fileName) {
  if (filesViaOspApi()) return ospFiles.rename(doc.s3_key, fileName)
  const { data, error } = await db
    .from('s3_documents')
    .update({ file_name: fileName })
    .eq('s3_key', doc.s3_key)
    .select('*')
  if (error) throw error
  if (!data?.length) throw new Error('Файл не переименован: нет права или его уже удалили')
  return data[0]
}

// Файл заявки на проверку ДП/ДС — в другую часть «Документов» (меняется только doc_category; «Загружаемые документы» — 'general').
// Через osp-api право — как у удаления; иначе (прежний портал) — правило сотрудника и триггер заявки. Ответ — строка s3_documents.
export async function moveDocument(doc, category) {
  if (filesViaOspApi()) return ospFiles.move(doc.id, category)
  const { data, error } = await db.from('s3_documents').update({ doc_category: category }).eq('id', doc.id).select('*')
  if (error) throw error
  if (!data?.length) throw new Error('нет права или файл уже удалили')
  return data[0]
}

// Версии файла (миграция 20270307) на прежнем портале — правками строк по правилу сотрудника (через osp-api — сервер, с проверкой
// владельца, категории и права, server/osp-api/src/routes/s3Presign.js). Группа файла: есть — она, нет — новая.
async function legacyVersionGroup(documentId) {
  const { data: target, error } = await db.from('s3_documents').select('*').eq('id', documentId).maybeSingle()
  if (error) throw error
  if (!target) throw new Error('Файл, версию которого вы загружаете, не найден — обновите окно')
  if (!Object.hasOwn(target, 'version_group_id')) throw new Error('Версии файлов появятся после обновления базы')
  if (target.version_group_id) return target.version_group_id
  const { data, error: updateError } = await db.from('s3_documents').update({ version_group_id: generateUUID() })
    .eq('id', documentId).is('version_group_id', null).select('version_group_id')
  if (updateError) throw updateError
  if (data?.[0]?.version_group_id) return data[0].version_group_id
  const { data: again } = await db.from('s3_documents').select('version_group_id').eq('id', documentId).maybeSingle()
  if (!again?.version_group_id) throw new Error('Файл, версию которого вы загружаете, не найден — обновите окно')
  return again.version_group_id
}

// Файл doc — версия файла versionOf того же списка или, при versionOf = null, самостоятельный (своя группа из одного файла: связь
// снята явно). Остальные версии прежней группы остаются вместе. Ответ — строка s3_documents.
export async function setDocumentVersion(doc, versionOf) {
  if (filesViaOspApi()) return ospFiles.version(doc.id, versionOf)
  const group = versionOf ? await legacyVersionGroup(versionOf) : generateUUID()
  const { data, error } = await db.from('s3_documents').update({ version_group_id: group }).eq('id', doc.id).select('*')
  if (error) throw error
  if (!data?.length) throw new Error('Версия не изменена: нет права или файл уже удалили')
  return data[0]
}

// Описание файла заявки на ДС (надпись в строке файла): только notes в строке. Пустое — снять, в строке снова имя файла.
// Право — как у renameDocument. Ответ — строка s3_documents.
export async function describeDocument(doc, notes) {
  if (filesViaOspApi()) return ospFiles.describe(doc.s3_key, notes)
  const { data, error } = await db
    .from('s3_documents')
    .update({ notes: notes || null })
    .eq('s3_key', doc.s3_key)
    .select('*')
  if (error) throw error
  if (!data?.length) throw new Error('Описание не сохранено: нет права или файл уже удалили')
  return data[0]
}

// Список документов по владельцу.
// `category` (необязательно) — фильтр по `doc_category` (например 'vor').
export async function fetchDocuments(ownerType, ownerId, category = null) {
  let query = db
    .from('s3_documents')
    .select('*')
    .eq('owner_type', ownerType)
    .eq('owner_id', ownerId)
  if (category) query = query.eq('doc_category', category)
  const { data, error } = await query.order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

// Сводка документов контрагентов по категориям «Согласование СБ» и «Должная
// осмотрительность» (doc_category 'sb_approval'/'other'). Возвращает
// Map<counterpartyId, { sb: {date}|null, other: {date, count}|null }>, где date —
// created_at последнего документа категории. `ids` (необязательно) ограничивает
// выборку конкретными контрагентами (для реестра договоров); без ids — по всем.
export async function fetchCounterpartyDocSummary(ids = null) {
  if (Array.isArray(ids) && ids.length === 0) return new Map()
  const PAGE = 1000
  // Контрагентов реестра договоров — сотни: id порциями, иначе адрес запроса не проходит
  // (inChunks.js). Документы одного контрагента — в одной порции, «последний по дате» не меняется.
  const fetchRows = async (chunk) => {
    const part = []
    for (let from = 0; ; from += PAGE) {
      let query = db
        .from('s3_documents')
        .select('owner_id, doc_category, created_at')
        .eq('owner_type', 'counterparty')
        .in('doc_category', ['sb_approval', 'other'])
      if (chunk) query = query.in('owner_id', chunk)
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) throw error
      if (data?.length) part.push(...data)
      if (!data || data.length < PAGE) break
    }
    return part
  }
  const rows = Array.isArray(ids)
    ? (await Promise.all(chunkList(ids).map(fetchRows))).flat()
    : await fetchRows(null)

  const map = new Map()
  for (const r of rows) {
    let entry = map.get(r.owner_id)
    if (!entry) { entry = { sb: null, other: null }; map.set(r.owner_id, entry) }
    if (r.doc_category === 'sb_approval') {
      // created_at desc → первый встреченный = последний по дате.
      if (!entry.sb) entry.sb = { date: r.created_at }
    } else if (r.doc_category === 'other') {
      if (!entry.other) entry.other = { date: r.created_at, count: 1 }
      else entry.other.count += 1
    }
  }
  return map
}
