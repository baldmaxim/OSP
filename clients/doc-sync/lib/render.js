// Файлы, которыми владеет программа: «0. Карточка заявки.md», «Переписка.md», «История изменений.md» (ТЗ, п. 5.5).
//
// Они принадлежат программе и перезаписываются всегда, даже если сотрудник их правил, — но только тогда, когда
// изменилось содержимое: детерминированный текст (без времени формирования, без порядка обхода хешей) сравнивается с
// файлом на диске, и при совпадении файл не трогается, время его изменения остаётся прежним. Даты — по Москве
// (`ДД.ММ.ГГГГ`, со временем `ДД.ММ.ГГГГ ЧЧ:ММ` там, где важен момент).
//
// Состояния файла в карточке (раздел «Файлы»): «на портале», «удалён на портале <дата>», «изменён на ПК»,
// «изменён в хранилище», «нет в хранилище», «отпечаток не совпал с заявленным», «ожидает переноса»; к ним добавлено
// «не найден на портале (404)» — ответ 404 на файл из пакета (ТЗ, п. 5.4).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { formatCalendarDate, formatDate, formatDateTime } from './util.js'
import { baseOfRel, contractLabel, pairFiles, requestTypeLabel } from './layout.js'

export const PORTAL_URL = 'https://tender.su10.ru'
export const requestLink = (id) => `${PORTAL_URL}/doc-check-requests?request=${id}`
export const contractLink = (displayId) => `${PORTAL_URL}/contracts/registry?id=${displayId}`

const STATUS_LABELS = {
  cancelled: 'Отмена заявки',
  no_iv_visa: 'Нет визы ИВ',
  new: 'Новые заявки',
  in_progress: 'В работе',
  edo: 'Выгрузка по ЭДО',
  signal: 'Загрузка в Signal и Larix',
  accounting: 'Загрузка в 1С',
  done: 'Завершено',
  awaiting_scan: 'Ожидаем скан ДП/ДС, подписанного в бумажном виде',
}
const TYPE_TITLES = { dp: 'Проверка договора подряда', ds: 'Проверка дополнительного соглашения', dp_conclusion: 'Заявка на заключение договора подряда' }
// Роли сотрудников в истории изменений — по-русски (как в интерфейсе портала); неизвестный код выводится как есть.
export const ROLE_LABELS = {
  admin: 'Администратор',
  engineer: 'Инженер ОСП',
  economist: 'Экономист ОСП',
  lawyer: 'Юрист ОСП',
  construction_manager: 'Руководитель строительства',
  contractor: 'Подрядчик',
}
export const roleLabel = (code) => ROLE_LABELS[code] ?? code

export const FILE_STATE_LABELS = {
  onPortal: 'на портале',
  gone: (date) => `удалён на портале ${date}`,
  modifiedOnPc: 'изменён на ПК',
  changedInStorage: 'изменён в хранилище',
  missingInStorage: 'нет в хранилище',
  hashMismatch: 'отпечаток не совпал с заявленным',
  notFound: 'не найден на портале (404), пакет будет перечитан',
  serverError: 'сбой сервера, будет повторено',
  pendingMove: 'ожидает переноса',
  notDownloaded: 'ещё не скачан',
}

// ── Мелочи разметки ───────────────────────────────────────────────────────────────────────────────────────────────
export const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()
export const cell = (text) => oneLine(text).replace(/\|/g, '\\|') || '—'
export const value = (v) => (v === null || v === undefined || v === '' ? '—' : String(v))
export const person = (p) => (p?.name ? p.name : '—')
export const quote = (text) => String(text).replace(/\r\n?/g, '\n').split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')
export const bytes = (n) => (Number.isFinite(n) ? `${n} Б` : '—')

// ── Строки перечня файлов ─────────────────────────────────────────────────────────────────────────────────────────
// Перечень строится из пакета и раскладки: сначала файлы пакета в порядке пакета («.md» — строкой под своим PDF), затем
// исчезнувшие — по дате ухода и ID. Чистая функция: тот же вход — тот же результат.
export function fileRows(pkg, layout) {
  const files = layout?.files ?? {}
  const inPackage = new Set()
  const rows = []
  for (const f of pkg?.files ?? []) {
    for (const x of [f, ...pairFiles([f])]) {
      inPackage.add(x.id)
      rows.push({ id: x.id, name: x.name, size: x.size, declared: x.sha256 ?? null, rec: files[x.id] ?? null, gone: null })
    }
  }
  const gone = Object.entries(files).filter(([id, rec]) => !inPackage.has(id) && rec.goneAt && !rec.reg && !rec.unlinked)
    .sort(([ai, a], [bi, b]) => (a.goneAt < b.goneAt ? -1 : a.goneAt > b.goneAt ? 1 : ai < bi ? -1 : 1))
  for (const [id, rec] of gone) rows.push({ id, name: rec.name, size: rec.size ?? null, declared: rec.declared ?? null, rec, gone: rec.goneAt })
  return rows
}

// Текст состояния файла: части через «; ».
export function stateText(row) {
  const rec = row.rec
  if (!rec && !row.gone) return FILE_STATE_LABELS.notDownloaded
  const parts = []
  if (row.gone || rec?.goneAt) parts.push(FILE_STATE_LABELS.gone(formatDate(row.gone ?? rec.goneAt)))
  const state = rec?.state ?? null
  if (state === 'hash-mismatch') {
    parts.push(`${FILE_STATE_LABELS.hashMismatch} (заявлен ${rec.declared ?? 'размер'}, получен ${rec.sha256})`)
  } else if (state === 'changed-in-storage') parts.push(FILE_STATE_LABELS.changedInStorage)
  else if (state === 'missing-in-storage') parts.push(FILE_STATE_LABELS.missingInStorage)
  else if (state === 'not-found') parts.push(FILE_STATE_LABELS.notFound)
  else if (state === 'server-error') parts.push(FILE_STATE_LABELS.serverError)
  else if (!parts.length) parts.push(FILE_STATE_LABELS.onPortal)
  if (rec?.modifiedOnPc) parts.push(FILE_STATE_LABELS.modifiedOnPc)
  if (rec?.pendingMove) parts.push(FILE_STATE_LABELS.pendingMove)
  return parts.join('; ')
}

// Путь файла для показа в карточке: относительно папки заявки.
const shownPath = (rec, folderRel) => {
  if (!rec?.path) return null
  return folderRel && rec.path.startsWith(`${folderRel}/`) ? rec.path.slice(folderRel.length + 1) : rec.path
}

// Строки о записи реестра в карточке заявки: подпись, ссылка на реестр, отметка об удалении на портале.
function contractLines(c) {
  const out = [`- ${contractLabel(c)}: ${contractLink(c.displayId)}`]
  if (c.deletedAt) out.push(`- Запись ID ${c.displayId} удалена на портале ${formatDate(c.deletedAt)}`)
  return out
}

// ── Карточка заявки ───────────────────────────────────────────────────────────────────────────────────────────────
// contract — пакет записи реестра, созданной из заявки (или null, если её пакета ещё нет); missingSince — ISO, когда ID
// исчез из индекса (отметка ядра) или null.
// related — остальные записи реестра, показанные в разделе 5 (цепочка до основного договора, при registry.allDs — все ДС): пакеты.
export function renderCard({ pkg, layout, contract = null, related = [], missingSince = null }) {
  const r = pkg.request
  const folderRel = layout?.folder ?? ''
  const marks = []
  if (missingSince) marks.push(`Нет на портале с ${formatDate(missingSince)}`)
  if (r.deletedAt) marks.push(`Удалена на портале ${formatDate(r.deletedAt)}`)
  if (r.archivedAt) marks.push(`В архиве с ${formatDate(r.archivedAt)}`)

  const lines = []
  lines.push(`# Заявка ID ${r.number} — ${requestTypeLabel(r.type)}`, '')
  lines.push('*Файл формирует программа выгрузки и перезаписывает при изменении заявки. Свои заметки держите в файлах с другими именами.*', '')
  if (marks.length) lines.push(...marks.map((m) => `- **${m}**`), '')

  lines.push('## Реквизиты', '', '| Поле | Значение |', '|---|---|')
  const rows = [
    ['ID заявки', r.number],
    ['Ссылка на портал', requestLink(r.id)],
    ['Вид заявки', TYPE_TITLES[r.type] ?? r.type],
    ['Этап', STATUS_LABELS[r.status] ?? r.status],
    ['Приоритет', r.priority],
    ['Метки', (r.labels ?? []).join(', ')],
    ['Срок', r.dueDate ? formatCalendarDate(r.dueDate) : null],
    ['Номер документа', r.docNumber],
    ['Дата документа', r.docDate ? formatCalendarDate(r.docDate) : null],
    ['Объект', r.object ? `${r.object.name}${r.object.code ? ` (код ${r.object.code})` : ''}` : null],
    ['Контрагент', r.counterparty ? `${r.counterparty.name}${r.counterparty.inn ? `, ИНН ${r.counterparty.inn}` : ''}` : null],
    ['Тендер', r.tenderId],
    ['Автор', person(r.author)],
    ['Исполнители', (r.assignees ?? []).map(person).join(', ')],
    ['Исполнители (вручную)', (r.manualAssignees ?? []).join(', ')],
    ['Ответственный за ПСДЦ', r.psdcResponsible ? person(r.psdcResponsible) : null],
    ['Письмо', r.emailLink],
    ['Создана', formatDateTime(r.createdAt)],
    ['Архивирована', r.archivedAt ? formatDateTime(r.archivedAt) : null],
    ['Удалена', r.deletedAt ? formatDateTime(r.deletedAt) : null],
  ]
  for (const [name, v] of rows) lines.push(`| ${name} | ${cell(value(v))} |`)
  lines.push('')

  if ((r.steps ?? []).length) {
    lines.push('## Пункты карточки', '')
    for (const s of r.steps) lines.push(`- [${s.done ? 'x' : ' '}] ${oneLine(s.title)}`)
    lines.push('')
  }
  if (r.notes) lines.push('## Примечание', '', quote(r.notes), '')

  lines.push('## Запись реестра', '')
  if (!r.contractId) {
    lines.push('Запись реестра из заявки не создана.', '')
  } else if (!contract?.contract) {
    lines.push(`Запись реестра создана (${r.contractId}); её пакет ещё не получен.`, '')
  } else {
    // Записи из самой заявки нет: портал назвал основной договор, к которому относится ДС.
    if (contract.contract.requestId !== r.id && r.type === 'ds') lines.push('Запись реестра из заявки не создана. Основной договор, к которому относится ДС:', '')
    for (const item of [contract, ...related.filter((x) => x?.contract && x.contract.id !== contract.contract.id)]) lines.push(...contractLines(item.contract))
    lines.push('')
  }

  lines.push('## Файлы', '')
  const fileList = fileRows(pkg, layout)
  if (!fileList.length) {
    lines.push('Файлов нет.', '')
  } else {
    lines.push('| ID | Файл | Размер | SHA-256 | Состояние |', '|---|---|---|---|---|')
    for (const row of fileList) {
      const rec = row.rec
      const where = shownPath(rec, folderRel)
      const sha = rec?.sha256 ?? row.declared
      lines.push(`| ${row.id} | ${cell(where ?? row.name)} | ${cell(bytes(rec?.size ?? row.size))} | ${cell(sha ?? 'не посчитан')} | ${cell(stateText(row))} |`)
    }
    lines.push('')
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

// ── Переписка ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function renderCorrespondence({ pkg, layout }) {
  const r = pkg.request
  const files = layout?.files ?? {}
  const known = new Map((pkg.files ?? []).map((f) => [f.id, f]))
  const lines = [`# Переписка по заявке ID ${r.number}`, '']
  const messages = pkg.messages ?? []
  if (!messages.length) {
    lines.push('Сообщений нет.', '')
  } else {
    lines.push(`Сообщений: ${messages.length}.`, '')
    for (const m of messages) {
      lines.push(`## ${formatDateTime(m.at)} — ${person(m.author)}`, '')
      lines.push(m.text ? String(m.text).replace(/\r\n?/g, '\n') : '(без текста)', '')
      if ((m.fileIds ?? []).length) {
        lines.push('Вложения:')
        for (const fid of m.fileIds) {
          const rec = files[fid]
          const f = known.get(fid)
          const shown = rec?.path ? `Вложения/${baseOfRel(rec.path)}` : (f?.name ?? 'файл не найден в пакете')
          lines.push(`- ${shown} (ID ${fid})${rec && !rec.path ? ` — ${stateText({ rec, gone: null })}` : ''}`)
        }
        lines.push('')
      }
    }
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

// ── История изменений ──────────────────────────────────────────────────────────
// Что произошло, словами — как в окне заявки на портале (src/components/doccheck/DocCheckDetailModal.jsx, EVENT_LABEL). База пишет
// смену статуса и полей БЕЗ описания (description = null), а у `file_attached` и `file_removed` описание одно и то же — «часть: имя»,
// поэтому одного описания мало: подпись события — по коду, значения — «старое → новое». Своя копия словарей: клиент не импортирует
// ничего из src/. Неизвестный код события и поля выводится как есть.
const EVENT_LABELS = {
  created: 'Заявка создана',
  status_changed: 'Смена статуса',
  field_updated: 'Изменение поля',
  soft_deleted: 'Заявка удалена',
  restored: 'Заявка восстановлена',
  archived: 'Заявка в архиве',
  unarchived: 'Заявка возвращена из архива',
  file_attached: 'Файл прикреплён',
  file_removed: 'Файл откреплён',
  file_renamed: 'Файл переименован',
  file_moved: 'Файл перенесён',
  file_replaced: 'Файл заменён',
  contract_created: 'Внесена в реестр',
  registry_skipped: 'Не внесена в реестр',
}
const FILE_EVENTS = new Set(['file_attached', 'file_removed', 'file_renamed', 'file_moved', 'file_replaced'])
// Подписи полей заявки (src/utils/docCheckHelpers.js, FIELD_LABEL).
const FIELD_LABELS = {
  object_id: 'Объект',
  counterparty_id: 'Контрагент',
  doc_type: 'Тип документа',
  doc_number: 'Номер',
  doc_date: 'Дата документа',
  notes: 'Примечание',
  assignee_ids: 'Исполнители',
  manual_assignees: 'Исполнители без учётной записи',
  email_link: 'Ссылка на письмо',
  due_date: 'Срок',
  priority: 'Приоритет',
  color: 'Цвет',
  labels: 'Метки',
  archived_at: 'Архив',
  created_at: 'Дата создания',
  created_by_name: 'Кто создал',
  psdc_responsible_id: 'Согласование ПСДЦ: ответственный',
  tender_id: 'Тендер',
}
const PRIORITY_LABELS = { high: 'Высокий', normal: 'Обычный', low: 'Низкий' }
const COLOR_LABELS = {
  red: 'Красный', orange: 'Оранжевый', yellow: 'Жёлтый', green: 'Зелёный', teal: 'Бирюзовый', blue: 'Синий', violet: 'Фиолетовый', pink: 'Розовый',
}
const CATEGORY_LABELS = { doc_check_concept_agreement: 'Понятийное соглашение', doc_check_chat: 'Обсуждение' }
const eventLabel = (event) => EVENT_LABELS[event] ?? event
const statusName = (code) => (code == null || code === '' ? '—' : (STATUS_LABELS[code] ?? String(code)))

// Значение поля в истории — словами. Поля-ссылки (объект, контрагент, тендер, исполнители) в истории хранятся идентификаторами:
// текущие объект, контрагент и исполнители заявки называются по имени, остальные — «ID» и первые знаки идентификатора.
function historyValue(field, v, request) {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '—'
  const known = new Map()
  if (request?.object?.id) known.set(request.object.id, request.object.name)
  if (request?.counterparty?.id) known.set(request.counterparty.id, request.counterparty.name)
  if (request?.psdcResponsible?.id) known.set(request.psdcResponsible.id, request.psdcResponsible.name)
  for (const a of request?.assignees ?? []) if (a?.id) known.set(a.id, a.name)
  const ref = (id) => oneLine(known.get(id) || `ID ${String(id).slice(0, 8)}`)
  switch (field) {
    case 'object_id': case 'counterparty_id': case 'tender_id': case 'psdc_responsible_id': return ref(v)
    case 'assignee_ids': return Array.isArray(v) ? v.map(ref).join(', ') : ref(v)
    case 'labels': case 'manual_assignees': return Array.isArray(v) ? v.map(oneLine).join(', ') : oneLine(v)
    case 'priority': return PRIORITY_LABELS[v] ?? oneLine(v)
    case 'color': return COLOR_LABELS[v] ?? oneLine(v)
    case 'doc_type': return requestTypeLabel(v)
    case 'due_date': case 'doc_date': return formatCalendarDate(v) || oneLine(v)
    case 'created_at': case 'archived_at': return formatDateTime(v) || oneLine(v)
    default: return typeof v === 'object' ? oneLine(JSON.stringify(v)) : oneLine(v)
  }
}

// Файл в записи истории: часть заявки и имя (описание пишет база; нет описания — собираем из снимка файла).
function fileText(h) {
  const description = oneLine(h.description)
  if (description) return description
  const file = (h.new && typeof h.new === 'object' ? h.new : null) ?? (h.old && typeof h.old === 'object' ? h.old : null) ?? {}
  return [CATEGORY_LABELS[file.category] ?? 'Загружаемые документы', file.file_name].filter(Boolean).join(': ')
}

// Одна запись истории словами: «Смена статуса: Новые заявки → В работе», «Изменение поля «Срок»: — → 25.12.2026»,
// «Файл откреплён: Загружаемые документы: ДС № 3.docx». Описание базы, если оно что-то добавляет, идёт после.
export function historyText(h, request = null) {
  const label = eventLabel(h.event)
  const description = oneLine(h.description)
  let head = label
  let details = ''
  if (h.event === 'status_changed') {
    details = `${statusName(h.old)} → ${statusName(h.new)}`
  } else if (h.event === 'field_updated') {
    head = `${label} «${FIELD_LABELS[h.field] ?? h.field ?? '—'}»`
    details = `${historyValue(h.field, h.old, request)} → ${historyValue(h.field, h.new, request)}`
  } else if (FILE_EVENTS.has(h.event)) {
    details = fileText(h)
  } else if (!(h.event in EVENT_LABELS)) {
    head = [h.event, h.field].filter(Boolean).join(' · ') || '—'
  }
  let text = details ? `${head}: ${details}` : head
  const informative = description && description.toLowerCase() !== label.toLowerCase() && !text.includes(description)
    && !(details && description.includes(details))
  if (informative) text += ` — ${description}`
  return text
}

export function renderHistory({ pkg }) {
  const r = pkg.request
  const lines = [`# История изменений заявки ID ${r.number}`, '']
  const history = pkg.history ?? []
  if (!history.length) {
    lines.push('Записей нет.', '')
  } else {
    lines.push(`Записей: ${history.length}.`, '')
    for (const h of history) {
      const who = h.actor?.name ? `${h.actor.name}${h.actor.role ? ` (${roleLabel(h.actor.role)})` : ''}` : '—'
      lines.push(`- ${formatDateTime(h.at)} — ${who}: ${historyText(h, r)}`)
    }
    lines.push('')
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

// ── Запись на диск ────────────────────────────────────────────────────────────────────────────────────────────────
// Записывает файл, только если содержимое изменилось. Временный файл — в `.sync` (его чистит буфер при запуске), а не
// рядом с карточкой: оборванная запись не оставляет в папке заявки скрытого мусора.
// Возвращает true (записал), false (содержимое то же) или 'busy' — файл занят в Windows (открыт в редакторе): переименование
// повторяется на доли секунды, как при записи буфера (util.js), и если не вышло, исключения нет — вызывающий отмечает «дописать
// на шаге 0». Временный файл при этом убирается.
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES'])
const RENAME_ATTEMPTS = 5
const plainPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function writeIfChanged({ file, text, tempDir, fsp = fs.promises, pause = plainPause }) {
  const data = Buffer.from(text, 'utf8')
  try {
    const current = await fsp.readFile(file)
    if (current.equals(data)) return false
  } catch (err) {
    if (BUSY.has(err?.code)) return 'busy'
    if (err?.code !== 'ENOENT') throw err
  }
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.mkdir(tempDir, { recursive: true })
  const tmp = path.join(tempDir, `.md-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`)
  try {
    await fsp.writeFile(tmp, data)
    for (let attempt = 1; ; attempt++) {
      try {
        await fsp.rename(tmp, file)
        return true
      } catch (err) {
        if (attempt >= RENAME_ATTEMPTS || !BUSY.has(err?.code)) throw err
        await pause(40 * attempt)
      }
    }
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {})
    if (BUSY.has(err?.code)) return 'busy'
    throw err
  }
}
