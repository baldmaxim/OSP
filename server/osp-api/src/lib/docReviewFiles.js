// Выдача оригинала файла для программы на ПК (ТЗ «API выгрузки заявок ДП/ДС», п. 4.6): чистые помощники без базы и хранилища —
// разбор Range и If-Range, план ответа (200, 206, 416), заголовки. Маршрут — src/routes/docReview.js (GET и HEAD /files/:id).
//
//   const plan = planFile({ size, etag, range: request.headers.range, ifRange: request.headers['if-range'] })
//   // { status: 200, start: 0, end: size - 1, length: size }  — файл целиком
//   // { status: 206, start, end, length }                    — один диапазон (bytes=N-, bytes=N-M, bytes=-K)
//   // { status: 416 }                                        — диапазон вне файла (Content-Range: bytes */<размер>)
//
// Правила (RFC 9110, п. 14):
//   • Один диапазон трёх видов: «bytes=N-», «bytes=N-M», «bytes=-K»; единица «bytes» — без учёта регистра. Несколько диапазонов,
//     другая единица и любая иная запись (в том числе «bytes=5-3», где конец меньше начала) игнорируются: ответ — файл целиком.
//   • Начало за концом файла — 416; «bytes=-0» и любой диапазон пустого файла — тоже 416. Конец за пределами файла обрезается по
//     концу; «bytes=-K», где K больше размера, — весь файл с кодом 206.
//   • If-Range сравнивается строго: только ETag объекта (сильный, как отдан в ответе). Слабый W/"…", чужой ETag и дата (Last-Modified
//     сервер не отдаёт) — Range игнорируется, ответ — файл целиком. Без Range заголовок If-Range ничего не меняет.

const RANGE_FROM = /^bytes=(\d+)-(\d*)$/i
const RANGE_LAST = /^bytes=-(\d+)$/i

// Один разобранный диапазон для файла размером size: { start, end } (включительно), { unsatisfiable: true } или null (игнорировать).
export function parseRange(header, size) {
  const value = Array.isArray(header) ? header.join(', ') : header
  if (typeof value !== 'string') return null
  const text = value.trim()
  let m = RANGE_FROM.exec(text)
  if (m) {
    const start = Number(m[1])
    if (m[2] === '') return start >= size ? { unsatisfiable: true } : { start, end: size - 1 }
    const end = Number(m[2])
    if (end < start) return null
    return start >= size ? { unsatisfiable: true } : { start, end: Math.min(end, size - 1) }
  }
  m = RANGE_LAST.exec(text)
  if (m) {
    const last = Number(m[1])
    if (last === 0 || size === 0) return { unsatisfiable: true }
    return { start: Math.max(size - last, 0), end: size - 1 }
  }
  return null
}

// If-Range разрешает диапазон, только если это тот же сильный ETag. Заголовка нет — диапазон разрешён.
export function ifRangeAllows(header, etag) {
  if (header === undefined || header === null) return true
  const value = String(Array.isArray(header) ? header.join(', ') : header).trim()
  return value !== '' && !value.startsWith('W/') && value === etag
}

export function planFile({ size, etag, range, ifRange }) {
  const whole = { status: 200, start: 0, end: size - 1, length: size }
  if (range === undefined || range === null) return whole
  if (!ifRangeAllows(ifRange, etag)) return whole
  const parsed = parseRange(range, size)
  if (!parsed) return whole
  if (parsed.unsatisfiable) return { status: 416 }
  return { status: 206, start: parsed.start, end: parsed.end, length: parsed.end - parsed.start + 1 }
}

// Content-Type: сохранённый при загрузке MIME-тип, иначе application/octet-stream. Значение попадает в заголовок ответа, поэтому
// принимается только запись «тип/подтип» (необязательно с параметрами-токенами): всё прочее — octet-stream.
const TOKEN = "[A-Za-z0-9!#$&^_.+-]+"
const MEDIA_TYPE = new RegExp(`^${TOKEN}/${TOKEN}(?:\\s*;\\s*${TOKEN}=(?:${TOKEN}|"[^"\\\\\\r\\n]*"))*$`)
export const OCTET_STREAM = 'application/octet-stream'
export const contentType = (mime) => (typeof mime === 'string' && mime.length <= 200 && MEDIA_TYPE.test(mime.trim()) ? mime.trim() : OCTET_STREAM)

// Content-Disposition: attachment; filename*=UTF-8''<имя по RFC 5987>. Сырого имени в filename= нет: не-ASCII и кавычки в нём
// ломали бы заголовок. Кодируются все знаки, кроме attr-char (RFC 5987, п. 3.2.1): к encodeURIComponent добавлены ' ( ) *.
export function contentDisposition(name) {
  const text = String(name ?? '').toWellFormed()
  const encoded = encodeURIComponent(text || 'file').replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename*=UTF-8''${encoded}`
}

// Заголовки ответа 200 и 206 (и HEAD): содержимое без изменений, ETag объекта, докачка, без кеша и без угадывания типа браузером.
export function fileHeaders({ plan, size, etag, mime, name }) {
  const headers = {
    'content-type': contentType(mime),
    'content-length': String(plan.length),
    'accept-ranges': 'bytes',
    etag,
    'content-disposition': contentDisposition(name),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }
  if (plan.status === 206) headers['content-range'] = `bytes ${plan.start}-${plan.end}/${size}`
  return headers
}
