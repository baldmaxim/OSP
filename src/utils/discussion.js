// Обсуждение заявки: правила без React и без базы — общие для досок «Заявки на проверку ДП/ДС» и «Заявки на ДС». Компоненты —
// components/discussion, запросы — services/discussion.js. Имена колонок сообщения у обоих разделов одни: request_id, author_user_id,
// author_name, body, created_at, attachments. Только у «Заявок на ДС» — is_note (миграция 20270427): сообщение повторяет примечание
// заявки. Оно считается в общем числе, но не бывает ни новым, ни своим и на границу «прочитано» не влияет.

// Пределы — как ограничения в базе.
export const MAX_COMMENT_LENGTH = 4000
export const MAX_CHAT_FILES = 20

// Файлы, уже отправленные в обсуждении (id из снимков сообщений).
export function postedChatFileIds(comments) {
  const ids = new Set()
  for (const c of comments || []) for (const a of c.attachments || []) if (a?.id) ids.add(a.id)
  return ids
}

// Они же — списком для подраздела «Из обсуждения»: снимок файла из сообщения, кто и когда отправил. По порядку сообщений.
export function postedChatFiles(comments) {
  return (comments || []).flatMap(c => (c.attachments || []).filter(a => a?.id)
    .map(a => ({ ...a, uploaded_by_name: c.author_name, created_at: c.created_at })))
}

// Скриншот из буфера обмена браузер отдаёт с именем «image.png» (13.11.2026: скриншоты в переписке) — в переписке и в «Из
// обсуждения» он получает понятное имя: «Скриншот 13.11.2026 14-05-33.png» (двоеточий в имени файла Windows не допускает);
// несколько разом — с номером. Свои имена (файл скопировали в проводнике) не меняются.
const GENERIC_PASTE = /^image\.(png|jpe?g|gif|webp|bmp)$/i
export function screenshotFileName(mime, at = new Date(), n = 0) {
  const p = (x) => String(x).padStart(2, '0')
  const ext = { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }[String(mime || '').toLowerCase()] || 'png'
  const stamp = `${p(at.getDate())}.${p(at.getMonth() + 1)}.${at.getFullYear()} ${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}`
  return `Скриншот ${stamp}${n ? ` (${n})` : ''}.${ext}`
}
export const isGenericPasteName = (name) => !name || GENERIC_PASTE.test(String(name))

// Счётчик на карточке доски: заявка → сколько сообщений, а для «непрочитанных» (ниже) — время каждого
// сообщения коллег (мс) и своего последнего. Без myId все сообщения — чужие.
export const NO_CARD_COUNTS = Object.freeze({ commentsCount: 0, otherAts: Object.freeze([]), lastMineAt: 0 })
export function cardCountsById(comments, myId = null) {
  const map = new Map()
  for (const c of comments || []) {
    let cur = map.get(c.request_id)
    if (!cur) {
      cur = { commentsCount: 0, otherAts: [], lastMineAt: 0 }
      map.set(c.request_id, cur)
    }
    cur.commentsCount += 1
    if (c.is_note) continue
    const at = Date.parse(c.created_at) || 0
    if (myId && c.author_user_id === myId) cur.lastMineAt = Math.max(cur.lastMineAt, at)
    else cur.otherAts.push(at)
  }
  return map
}

// Те же числа? Сообщения только добавляются, поэтому хватает числа, своего последнего и последнего чужого.
export function sameCardCounts(a, b) {
  const last = (list) => (list?.length ? list[list.length - 1] : 0)
  return a.commentsCount === b.commentsCount && (a.lastMineAt || 0) === (b.lastMineAt || 0)
    && (a.otherAts?.length || 0) === (b.otherAts?.length || 0) && last(a.otherAts) === last(b.otherAts)
}

// ── «Прочитано» ──────────────────────────────────────────────────────────────
// Отметки сотрудника — { since, seen }: всё до since прочитано, seen[заявка] — самое позднее сообщение коллеги, которое он видел (мс).
export const toMs = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

// Ответ базы → { since, seen } с числами; испорченное — null (непрочитанных нет, лучше, чем подсветить всё).
export function normalizeTalkReads(raw) {
  const since = Number(raw?.since)
  if (!Number.isFinite(since)) return null
  const seen = {}
  for (const [id, ms] of Object.entries(raw?.seen && typeof raw.seen === 'object' ? raw.seen : {})) {
    const n = Number(ms)
    if (Number.isFinite(n)) seen[id] = n
  }
  return { since, seen }
}

// Новая отметка заявки поверх прежних (растёт, назад не идёт); без изменений — тот же объект.
export function withSeen(reads, requestId, at) {
  const ms = toMs(at)
  if (!reads || ms <= (reads.seen[requestId] || 0)) return reads
  return { ...reads, seen: { ...reads.seen, [requestId]: ms } }
}

// Граница «прочитано» заявки без учёта своих сообщений.
export function readMarkOf(reads, requestId) {
  if (!reads) return Number.POSITIVE_INFINITY
  return Math.max(reads.since, reads.seen[requestId] || 0)
}

// Сколько непрочитанных: counts — из cardCountsById (время чужих сообщений и своего последнего).
export function unreadTalkCount(counts, mark) {
  const others = counts?.otherAts
  if (!others || !others.length) return 0
  const after = Math.max(mark, counts.lastMineAt || 0)
  let n = 0
  for (const at of others) if (at > after) n += 1
  return n
}

// Своё последнее и самое позднее чужое сообщение в списке переписки (окно заявки).
export function talkTimes(comments, userId) {
  let lastMine = 0
  let lastOther = 0
  for (const c of comments || []) {
    if (c.is_note) continue
    const at = toMs(c.created_at)
    if (userId && c.author_user_id === userId) lastMine = Math.max(lastMine, at)
    else lastOther = Math.max(lastOther, at)
  }
  return { lastMine, lastOther }
}

// Сообщение подсвечивается в окне: чужое и позже границы.
export function isUnreadMessage(comment, userId, after) {
  if (comment.is_note) return false
  if (userId && comment.author_user_id === userId) return false
  return toMs(comment.created_at) > after
}
