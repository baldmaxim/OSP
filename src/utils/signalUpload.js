// Загрузка файла заявки в Signal — чистые правила окна (src/components/signal/SignalUploadDialog.jsx): имена папок и файла, черновая
// цепочка новых папок, строка пути, ключ повтора, тексты итога и отказа. Те же правила имён проверяет сервер
// (server/osp-api/src/lib/signalUpload.js, uploadName): здесь — только подсказка сразу при вводе.

export const UPLOAD_MAX_CHAIN = 5
export const UPLOAD_NAME_MAX = 255
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

// Имя папки или файла: после обрезки пробелов 1–255 знаков, без управляющих знаков, «/» и «\», не «.» и не «..». → текст ошибки | null.
export function uploadNameError(raw) {
  const name = String(raw ?? '').trim()
  if (!name) return 'Введите имя'
  if ([...name].length > UPLOAD_NAME_MAX) return `Не длиннее ${UPLOAD_NAME_MAX} знаков`
  if (CONTROL_RE.test(name)) return 'Без управляющих знаков и переносов строки'
  if (/[/\\]/.test(name)) return 'Без знаков «/» и «\\»'
  if (name === '.' || name === '..') return 'Имя не может быть «.» или «..»'
  if (typeof name.toWellFormed === 'function' && name !== name.toWellFormed()) return 'Недопустимые знаки в имени'
  return null
}

// Сравнение имён — как на сервере (server/osp-api/src/lib/signalUpload.js, nameKey): NFC, обрезка пробелов, без регистра.
export const uploadNameKey = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase()

// «Акт.pdf» → «Акт (2).pdf», «Акт (3).pdf»… — первое имя, которого нет среди занятых (то же правило, что у сервера: suggestName). null — не нашлось.
export function suggestUploadName(fileName, takenNames, max = UPLOAD_NAME_MAX) {
  const taken = new Set([...takenNames].map(uploadNameKey))
  const m = /^(.*?)(\.[^.\s]{1,10})?$/u.exec(fileName) || [fileName, fileName, '']
  const base = m[1] || fileName
  const ext = m[2] || ''
  for (let n = 2; n < 1000; n++) {
    const tail = ` (${n})${ext}`
    let head = [...base]
    if (head.length + [...tail].length > max) head = head.slice(0, Math.max(1, max - [...tail].length))
    const candidate = `${head.join('').trimEnd()}${tail}`
    if (!taken.has(uploadNameKey(candidate))) return candidate
  }
  return null
}

// Черновая цепочка: добавить звено (не больше пяти) или убрать последнее. Переименования нет.
export function addLink(chain, raw) {
  const name = String(raw ?? '').trim()
  if (uploadNameError(name) || chain.length >= UPLOAD_MAX_CHAIN) return chain
  return [...chain, name]
}
export const dropLastLink = (chain) => chain.slice(0, -1)

// Строка пути: путь выбранной папки (как отдал сервер — от границы объекта) и черновые звенья с меткой «новая».
// → [{ text, isNew }] — для разметки; pathText — одной строкой (подсказка, чтение диктором).
export function pathSegments(folder, chain) {
  if (!folder) return []
  return [{ text: folder.path || folder.name || '', isNew: false }, ...chain.map((text) => ({ text, isNew: true }))]
}
export const pathText = (folder, chain) => pathSegments(folder, chain).map((s) => (s.isNew ? `${s.text} (новая)` : s.text)).join(' / ')

// Ключ повтора — один на тело запроса: «Повторить» и «Проверить» шлют тот же ключ, изменили папку, цепочку или имя — новый.
// prev — { key, sig } прежней попытки или null; → { key, sig }.
export function attemptKeyFor(prev, body, newKey) {
  const rest = { ...(body || {}) }
  delete rest.idempotencyKey
  const sig = JSON.stringify(rest)
  return prev && prev.sig === sig ? prev : { key: newKey(), sig }
}

export const UPLOAD_STEP_TEXT = Object.freeze({
  check: 'Проверка',
  folders: 'Создание папок',
  upload: 'Загрузка файла',
  link: 'Привязка к договору',
})

// idLabel — ID документа для человека (у ДС — 131.1); нет его — сквозной.
// Итог загрузки для окна: { title, warning, linked, attention }. attention — жёлтая плашка (противоречие или ссылку сменил другой).
export function uploadOutcome(result, { displayId = null, idLabel = null } = {}) {
  const id = idLabel || (result?.contract?.displayId ?? displayId)
  if (result?.status === 'uploaded_not_linked') {
    return { title: 'Файл загружен, но ссылка договора за это время изменилась — не привязан', warning: null, linked: false, attention: true }
  }
  if (result?.status === 'uploaded') {
    return { title: 'Файл загружен в Signal без привязки к договору — ссылка договора прежняя', warning: null, linked: false, attention: false }
  }
  const conflict = result?.conflict
  return {
    title: `Файл загружен в Signal и привязан к договору${id != null ? ` ID ${id}` : ''}`,
    warning: conflict ? `Связь записана, но Signal видит противоречие: ${conflict.text || 'проверьте данные договора'}` : null,
    linked: true,
    attention: Boolean(conflict),
  }
}

// Отказ сервера → что показать и что предложить: retry 'same' — «Повторить» тем же ключом; 'check' — «Проверить» тем же ключом
// (загрузка ещё идёт или ответ не дошёл); 'reload' — данные изменились: окно перечитывает контекст, следующая попытка — с новым
// ключом; null — исправить ввод (имя, папку) или сообщить администратору.
export function uploadFailure(err) {
  const status = Number(err?.status ?? 0)
  const code = err?.code || null
  const step = err?.step && UPLOAD_STEP_TEXT[err.step] ? err.step : null
  const base = { code, step, stepText: step ? UPLOAD_STEP_TEXT[step] : null, suggestedName: err?.suggestedName || null }
  if (status === 0) return { ...base, text: 'Ответ сервера не дошёл — нажмите «Проверить»: загрузка с тем же ключом не повторится дважды', retry: 'check' }
  if (code === 'upload_in_progress') return { ...base, text: 'Загрузка ещё идёт', retry: 'check' }
  if (code === 'stale') return { ...base, text: 'Данные изменились — откройте окно заново', retry: 'reload' }
  if (code === 'OSP_READONLY') return { ...base, text: 'Портал на обслуживании — повторите позже', retry: 'same' }
  const text = err?.message || 'Загрузить не удалось'
  if (status === 429 || status >= 500) return { ...base, text, retry: 'same' }
  return { ...base, text, retry: null }
}
