// «.md» (распознанный текст) к PDF заявки ДП/ДС — один к одному (миграция 20270411, только новый портал). Имя всегда
// «<текущее имя PDF>.md»; хранится отдельно от файлов заявки, в s3_documents его нет.
import { docCheckMd } from '../api/docCheckMd'

export const MD_MAX_BYTES = 5 * 1024 * 1024

// Как doc_check_md_is_pdf в базе: по типу или по имени (браузер иногда присылает octet-stream).
export const isPdfDoc = (doc) => doc?.mime_type === 'application/pdf' || /\.pdf$/i.test(String(doc?.file_name || ''))
export const mdNameOf = (doc) => `${doc.file_name}.md`
export const mdAuthor = (md) => (md.uploadedBy?.kind === 'key' ? `ключ API: ${md.uploadedBy.name}` : md.uploadedBy?.name || '')

// Map ID PDF → .md. Отказ (нет функции на сервере, сеть) — исключением.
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
