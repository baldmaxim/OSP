// К каким файлам заявки прикладывают расшифровку «.md»: ко всем, кроме текстовых (решение владельца 29.12.2026).
// Как doc_check_md_is_pdf и request_md_is_text в базе (20270425): текстовому файлу расшифровка не нужна. Решает расширение, без него — тип;
// PDF — по типу или по имени (браузер иногда присылает octet-stream) — можно всегда.
const TEXT_NAME = /\.(md|markdown|txt|text|log|csv|tsv|rtf|doc|docx|docm|dot|dotx|odt|html|htm|xml|json)$/i
const TEXT_TYPE = /^(text\/|application\/(rtf|msword|json|xml|vnd\.openxmlformats-officedocument\.wordprocessingml\.|vnd\.oasis\.opendocument\.text))/i
export function canHaveMd(doc) {
  const name = String(doc?.file_name || '')
  if (String(doc?.mime_type || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(name)) return true
  return /\.[^.\s/]{1,10}$/.test(name) ? !TEXT_NAME.test(name) : !TEXT_TYPE.test(String(doc?.mime_type || ''))
}
