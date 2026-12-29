// Файлы «Заявок на ДС» (s3_documents, owner_type='dc_request'): разделы и ссылка на файл для выгрузки в Excel.

// Категории файлов заявки, у которых свой блок в колонке «Документы»:
// final — итоговые документы, check_report — отчёт по документам с этапа
// «Итог проверки». Всё остальное — рабочие файлы.
export const SPECIAL_DOC_CATEGORIES = new Set(['final', 'check_report'])

// Файлы обсуждения (миграция 20270424). К документам заявки не относятся: в окне — подразделом «Из обсуждения», в реестр и выгрузку не
// попадают. Страница отделяет их сразу после чтения (splitChatFiles), до разделов ниже они не доходят.
export const DC_CHAT_CATEGORY = 'dc_request_chat'

// Файл раздела, перенесённый в «Из обсуждения» (миграция 20270428): в переписке его нет, удалить можно. В окне стоит в «Из обсуждения»,
// в реестр и выгрузку, как и файлы обсуждения, не попадает.
export const DC_CHAT_MOVED_CATEGORY = 'dc_request_chat_moved'
export const isMovedToChat = d => d.doc_category === DC_CHAT_MOVED_CATEGORY

// Строки s3_documents → { docs: документы заявок, chatCounts: Map(заявка → сколько у неё файлов обсуждения) }.
export function splitChatFiles(rows) {
  const docs = []
  const chatCounts = new Map()
  for (const d of rows || []) {
    if (d.doc_category === DC_CHAT_CATEGORY) chatCounts.set(d.owner_id, (chatCounts.get(d.owner_id) || 0) + 1)
    else docs.push(d)
  }
  return { docs, chatCounts }
}

// Разделы — в том же порядке и с теми же подписями, что счётчики основного листа выгрузки.
export const DOC_SECTIONS = [
  { key: 'general', label: 'Документы', has: d => !SPECIAL_DOC_CATEGORIES.has(d.doc_category) && !isMovedToChat(d) },
  { key: 'check_report', label: 'Отчёт по документам', has: d => d.doc_category === 'check_report' },
  { key: 'final', label: 'Итоговые документы', has: d => d.doc_category === 'final' },
]

// Четвёртый раздел окна заявки: файлы, отправленные в обсуждении. В реестре и выгрузке его нет.
export const CHAT_SECTION = { key: 'chat', label: 'Из обсуждения' }

// Ссылка на файл ведёт на портал, а не в хранилище: подписанная ссылка cloud.ru живёт час, а файл Excel — годами.
// Портал открывает файл тому, кто вошёл и видит заявку в реестре (права — те же, что на странице).
export const DC_FILE_PARAM = 'file'
export const dcRequestFileLink = (docId, origin) =>
  `${origin}/dc-requests?${DC_FILE_PARAM}=${encodeURIComponent(docId)}`

// Строки листа «Документы»: заявки — в порядке выгрузки, внутри — по разделам, в разделе — по дате загрузки
// (docsByReq уже хронологический).
export function dcRequestDocRows(requests, docsByReq) {
  const rows = []
  for (const req of requests) {
    const docs = docsByReq.get(req.id) || []
    for (const section of DOC_SECTIONS) {
      for (const doc of docs.filter(section.has)) rows.push({ req, section, doc })
    }
  }
  return rows
}
