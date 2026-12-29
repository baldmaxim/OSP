import { useCallback, useSyncExternalStore } from 'react'
import { auth } from '../../api'
import { MAX_COMMENT_LENGTH } from '../../utils/discussion'

// Черновики сообщений обсуждения — в памяти вкладки, по пользователю и заявке: окно заявки закрыли, ушли по ссылке, открыли
// другую заявку — набранное и выбранные файлы на месте; перезагрузка страницы их стирает. Отправка идёт здесь же и от окна не
// зависит: outgoing — то, что отправляется сейчас (поле уже пустое); ушло — убирается, не ушло — возвращается в поле.

const EMPTY = Object.freeze({ text: '', pending: Object.freeze([]), outgoing: null })
const drafts = new Map() // ключ → { text, pending: [{ key, file }], outgoing: { text, pending, progress } | null }
const watchers = new Map() // ключ → кто перерисовывается при смене черновика
const sentWatchers = new Map() // ключ → открытые окна заявки: им сообщить об отправленном
const ANY = '*' // в sentWatchers — доски: им сообщать об отправленном по любой заявке
let fileSeq = 0

function watch(map, key, fn) {
  const set = map.get(key) || new Set()
  map.set(key, set.add(fn))
  return () => { set.delete(fn); if (!set.size) map.delete(key) }
}
const emit = (map, key, value) => [...(map.get(key) || [])].forEach(fn => fn(value))

export const draftKey = (userId, requestId) => `${userId || ''}:${requestId}`
export const readDraft = (key) => drafts.get(key) || EMPTY
export const isUnsent = ({ text, pending, outgoing }) => !!(outgoing || text.trim() || pending.length)

function write(key, patch) {
  const next = { ...readDraft(key), ...patch }
  if (next.text || next.pending.length || next.outgoing) drafts.set(key, next)
  else drafts.delete(key)
  emit(watchers, key)
}

export function useDraft(key) {
  const subscribe = useCallback((fn) => watch(watchers, key, fn), [key])
  return useSyncExternalStore(subscribe, () => readDraft(key))
}

export const setDraftText = (key, text) => write(key, { text })
export const addDraftFiles = (key, files) => write(key, { pending: [...readDraft(key).pending, ...files.map(file => ({ key: `p${++fileSeq}`, file }))] })
export const removeDraftFile = (key, id) => write(key, { pending: readDraft(key).pending.filter(p => p.key !== id) })

// Вопрос перед закрытием окна с неотправленным. Согласие стирает набранное и выбранное; начатую отправку не отменяет.
export function confirmDropDraft(key) {
  if (!window.confirm('Сообщение в обсуждении не отправлено. Закрыть окно без него?')) return false
  write(key, { text: '', pending: [] })
  return true
}

// fn({ row, origin, files }) — сообщение заявки ушло; origin — окно, начавшее отправку, files — сколько в нём файлов.
export const onDraftSent = (key, fn) => watch(sentWatchers, key, fn)
// fn({ service, userId, files, open }) — ушло сообщение какой-то заявки; open — её окно сейчас открыто.
export const onAnyDraftSent = (fn) => watch(sentWatchers, ANY, fn)

// Кто сейчас вошёл по отношению к автору черновика: 'author' — он; 'other' — другой или никто; 'unknown' — проверить не удалось.
// Выход собственным входом страницу не перезагружает, а автора сообщения и файла база берёт из сессии. При сбое связи оба входа
// не бросают, а отвечают без сессии и с error — это не «никто не вошёл».
const whoIsIn = (userId) => auth.getSession().then(({ data, error }) => {
  if (error) return 'unknown'
  return userId && data?.session?.user?.id === userId ? 'author' : 'other'
}, () => 'unknown')

// Отправить черновик: сначала файлы, потом сообщение. Пока идёт отправка, вторая не начинается. userId — чей черновик: перед каждой
// загрузкой и перед сообщением сверяется с вошедшим, при расхождении всё возвращается в черновик.
export async function sendDraft(key, { service, requestId, userId, origin, onFilesSent }) {
  const { text, pending, outgoing } = readDraft(key)
  const body = text.trim()
  if (outgoing || (!body && !pending.length) || body.length > MAX_COMMENT_LENGTH) return
  const step = (progress) => write(key, { outgoing: { text, pending, progress } })
  write(key, { text: '', pending: [], outgoing: { text, pending, progress: '' } })
  const uploaded = []
  let row
  let stopped = null // чем ответила проверка, остановившая отправку
  const checkUser = async () => {
    const who = await whoIsIn(userId)
    if (who === 'author') return
    stopped = who
    throw new Error('отправка остановлена')
  }
  try {
    for (const [i, p] of pending.entries()) {
      step(pending.length > 1 ? `Загрузка файлов: ${i + 1} из ${pending.length}…` : 'Загрузка файла…')
      await checkUser()
      try {
        uploaded.push(await service.upload(requestId, p.file))
      } catch (err) {
        throw new Error(`${p.file.name}: ${err.message || err}`)
      }
    }
    if (uploaded.length) step('Отправка…')
    await checkUser()
    row = await service.send(requestId, body, uploaded.map(d => d.id))
  } catch (err) {
    // Сообщение не ушло: черновики вложений — убрать (их автор может), текст и файлы — обратно в поле, перед набранным позже.
    for (const doc of uploaded) service.removeDraft(doc).catch(() => {})
    const later = readDraft(key)
    write(key, { text: [text, later.text].filter(part => part.trim()).join('\n'), pending: [...pending, ...later.pending], outgoing: null })
    const who = stopped || await whoIsIn(userId)
    // Вошёл другой или никто — молча: сообщение об ошибке показало бы ему имя чужого файла.
    if (who === 'other') return
    // Проверить не удалось — перед экраном может быть кто угодно: без имени файла и текста сообщения.
    const kept = pending.length ? (body ? 'Текст и файлы сохранены' : 'Файлы сохранены') : 'Текст сохранён'
    alert('Не удалось отправить сообщение: ' + (who === 'unknown' ? `нет связи с сервером. ${kept} — отправьте ещё раз.` : err.message || err))
    return
  }
  write(key, { outgoing: null })
  const open = sentWatchers.has(key)
  emit(sentWatchers, key, { row, origin, files: uploaded.length })
  emit(sentWatchers, ANY, { service, userId, files: uploaded.length, open })
  if (uploaded.length) onFilesSent?.()
}
