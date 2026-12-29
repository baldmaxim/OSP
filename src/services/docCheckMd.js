// «.md» (распознанный текст) к файлу заявки ДП/ДС или заявки на ДС — один к одному (миграции 20270411 и 20270425, только новый
// портал). Имя всегда «<текущее имя файла>.md»; хранится отдельно от файлов заявки, в s3_documents его нет.
import { docCheckMd } from '../api/docCheckMd'

export { canHaveMd } from '../utils/fileMd'

export const MD_MAX_BYTES = 5 * 1024 * 1024

export const mdNameOf = (doc) => `${doc.file_name}.md`
export const mdAuthor = (md) => (md.uploadedBy?.kind === 'key' ? `ключ API: ${md.uploadedBy.name}` : md.uploadedBy?.name || '')

// Map ID файла → .md. Отказ (нет функции на сервере, сеть) — исключением.
export async function fetchDocCheckMd(requestId) {
  return new Map((await docCheckMd.list(requestId)).map((item) => [item.sourceId, item]))
}

export const openDocCheckMd = (sourceId, signal) => docCheckMd.open(sourceId, { signal })
export const readDocCheckMdText = async (sourceId, signal) => (await openDocCheckMd(sourceId, signal)).text()

// → запись о .md после загрузки. Предел — как на сервере: больше него файл не отправляется.
export async function saveDocCheckMd(sourceId, file) {
  if (file.size > MD_MAX_BYTES) throw new Error(`Файл .md больше ${MD_MAX_BYTES / 1024 / 1024} МиБ`)
  return (await docCheckMd.put(sourceId, file)).md
}

export const removeDocCheckMd = (sourceId) => docCheckMd.remove(sourceId)
