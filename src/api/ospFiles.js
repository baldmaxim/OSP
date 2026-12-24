// Файлы документов через свой API (osp-api, флаг ospApiFilesV2) — с ключом операции. Ключ (UUIDv7)
// один на выбранный файл: повтор любого шага возвращает тот же документ, второй строки s3_documents и
// второго объекта в бакете не бывает (server/osp-api/src/routes/s3Presign.js).
//   загрузка — upload → PUT в хранилище (до 3 попыток, каждая с новой ссылкой на тот же ключ) →
//              confirm (до 3 попыток) → строка s3_documents; onProgress({ stage, loaded, total }) — ход для кнопки:
//              'prepare' (отпечаток файла и ссылка), 'send' (отправлено loaded из total байт), 'save' (подтверждение);
//              putImpl (необязательно) — отправка с ходом и сторожем (storagePut.js), без него — fetchImpl;
//   удаление — delete: сервер удаляет сначала строку, затем объект; повтор безопасен (до 3 попыток);
//   переименование — rename: новое имя в строке, объект не меняется; повтор безопасен (до 3 попыток);
//   версии — upload с versionOf (новая версия файла того же списка) и version: файл — версия другого или самостоятельный
//            (s3_documents.version_group_id, 20270307); повтор безопасен;
//   перенос — move: файл заявки на проверку ДП/ДС в другую часть «Документов» (doc_category); повтор безопасен.
// Модуль чистый: вызов сервера, fetch, хэш, ключ и паузы передаются извне (tests/osp-api/client.test.mjs).

const PUT_ATTEMPTS = 3
const CONFIRM_ATTEMPTS = 3
const DELETE_ATTEMPTS = 3
const RENAME_ATTEMPTS = 3
// Крупнее — без sha256: SubtleCrypto читает файл в память целиком. Повтор узнаётся и без него — по
// владельцу, имени, типу и размеру.
export const HASH_MAX_BYTES = 256 * 1024 * 1024

export async function sha256Hex(file) {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

// Ошибка ответа сервера: текст из тела, код OSP_* и статус — по ним решаем, повторять ли.
async function failure(error) {
  const err = new Error(error?.message || 'Ошибка запроса к серверу')
  const ctx = error?.context
  if (ctx && typeof ctx.clone === 'function') {
    err.status = ctx.status
    const body = await ctx.clone().json().catch(() => null)
    if (body?.error) err.message = body.error
    if (body?.code) err.code = body.code
  } else {
    err.network = true
  }
  return err
}

// Повторяем сбой сети, перегрузку и ошибку сервера. Отказ по правам, 404, 409 — нет: повтор их не исправит.
const retryable = (err) => Boolean(err.network) || err.status === 429 || err.status >= 500

export function createOspFiles({ call, fetchImpl, putImpl = null, digest, newId, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const invoke = async (body) => {
    const { data, error } = await call(body)
    if (error) throw await failure(error)
    if (data?.error) throw new Error(data.error)
    return data
  }

  const withRetries = async (attempts, step, canRetry) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await step(attempt)
      } catch (err) {
        if (attempt >= attempts || !canRetry(err)) throw err
        await sleep(1000 * attempt)
      }
    }
  }

  async function upload({ file, ownerType, ownerId, notes = null, category = null, folderDate = null, versionOf = null, onProgress = null }) {
    // attempt — какая попытка отправки (на кнопке «попытка 2 из 3», чтобы повтор не выглядел зависанием).
    const progress = (stage, loaded = 0, attempt = 1) => onProgress?.({ stage, loaded, total: file.size, attempt, attempts: PUT_ATTEMPTS })
    progress('prepare')
    const fileFields = {
      operation_id: newId(),
      owner_type: ownerType,
      owner_id: ownerId,
      file_name: file.name,
      mime_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
      sha256: file.size <= HASH_MAX_BYTES ? await digest(file).catch(() => null) : null,
    }

    const already = await withRetries(PUT_ATTEMPTS, async (attempt) => {
      // Категория — и при запросе ссылки: у некоторых категорий своё право вместо права раздела владельца.
      const up = await invoke({ action: 'upload', ...fileFields, ...(category ? { category } : {}) })
      if (up.already) return up.document
      progress('send', 0, attempt)
      let res
      try {
        res = putImpl
          ? await putImpl(up.presigned_url, { body: file, contentType: fileFields.mime_type, onProgress: (loaded) => progress('send', loaded, attempt) })
          : await fetchImpl(up.presigned_url, { method: 'PUT', headers: { 'Content-Type': fileFields.mime_type }, body: file })
      } catch (e) {
        if (e?.name === 'StorageStalledError') throw e
        throw Object.assign(new Error(`Хранилище недоступно: ${e?.message || e}`), { network: true })
      }
      if (!res.ok) {
        // 403 — ссылка истекла: следующая попытка берёт новую на тот же ключ.
        throw Object.assign(new Error(`S3 PUT не удался (${res.status} ${res.statusText})`), { status: res.status, put: true })
      }
      return null
    }, (err) => retryable(err) || Boolean(err.put))
    if (already) return already

    progress('save', file.size)
    // Папка с датой (S3DocumentList с dateFolders) и версия: только если выбраны — прежний сервер полей не знает.
    const confirmed = await withRetries(CONFIRM_ATTEMPTS,
      () => invoke({
        action: 'confirm', ...fileFields, category, notes,
        ...(folderDate ? { folder_date: folderDate } : {}),
        ...(versionOf ? { version_of: versionOf } : {}),
      }),
      (err) => retryable(err) || err.code === 'OSP_NOT_UPLOADED')
    return confirmed.document
  }

  function downloadUrl(s3Key, { fileName = null, download = false } = {}) {
    return invoke({
      action: 'download',
      s3_key: s3Key,
      ...(download ? { download: true } : {}),
      ...(fileName ? { file_name: fileName } : {}),
    })
  }

  function remove(s3Key) {
    return withRetries(DELETE_ATTEMPTS, () => invoke({ action: 'delete', s3_key: s3Key }), retryable)
  }

  async function rename(s3Key, fileName) {
    const renamed = await withRetries(RENAME_ATTEMPTS,
      () => invoke({ action: 'rename', s3_key: s3Key, file_name: fileName }), retryable)
    return renamed.document
  }

  // Описание файла заявки на ДС: то же, что переименование, но меняется notes. Пустое — снять.
  async function describe(s3Key, notes) {
    const described = await withRetries(RENAME_ATTEMPTS,
      () => invoke({ action: 'describe', s3_key: s3Key, notes }), retryable)
    return described.document
  }

  // Строки распознанного документа поставщика при файле расценки снабжения (osp-api, действие supply-notes). onlyIf: null —
  // только если строк ещё нет; строка — только если при файле ещё она; undefined — без условия. → число изменённых строк.
  async function supplyNotes(documentId, notes, onlyIf) {
    const res = await withRetries(RENAME_ATTEMPTS, () => invoke({
      action: 'supply-notes', document_id: documentId, notes,
      ...(onlyIf === undefined ? {} : { only_if: onlyIf }),
    }), retryable)
    return res.changed ?? 0
  }

  // Файл — версия файла versionOf того же списка; versionOf = null — самостоятельный. → строка s3_documents.
  async function version(documentId, versionOf) {
    const res = await withRetries(RENAME_ATTEMPTS,
      () => invoke({ action: 'version', document_id: documentId, version_of: versionOf || null }), retryable)
    return res.document
  }

  // Файл заявки на проверку ДП/ДС — в другую часть «Документов» (category — doc_category части). → строка s3_documents.
  async function move(documentId, category) {
    const res = await withRetries(RENAME_ATTEMPTS,
      () => invoke({ action: 'move', document_id: documentId, category }), retryable)
    return res.document
  }

  return { upload, downloadUrl, remove, rename, describe, supplyNotes, version, move }
}
