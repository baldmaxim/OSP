// Пути и имена в архиве (ТЗ, п. 5.5, 5.6). Чистые функции без обращений к диску: тесты гоняют их на правилах Windows
// (`path.win32`) прямо в Linux.
//
// Пути в раскладке (layout.files[<id>].path, layout.folder) хранятся ОТНОСИТЕЛЬНО корня архива с разделителем «/»: так
// запись буфера не зависит от диска и от способа записи корня, а в имени «/» быть не может (санитизация его убирает).
// Настоящий путь собирает вызывающий: path.join(root, ...rel.split('/')).
//
//   <корень>/<папка объекта>/<контрагент>/ID <number> — <ДП | ДС | Заключение ДП>/
//       0. Карточка заявки.md
//       1. Понятийное соглашение/    2. Загружаемые документы/    3. Обсуждение/(Вложения/, Переписка.md)
//       4. История изменений/(История изменений.md)    5. Основания и согласования/ (этап 6б)
//       6. Проверка ИИ/    9. Редакции/
//
//   «.md» (распознанный текст, files[].md пакета) лежит рядом со своим PDF под его именем: «<имя PDF>.md».
//
// Что здесь решено и почему:
//   • Санитизация: `< > : " / \ | ? *` и управляющие знаки заменяются на «_»; точки и пробелы в конце и пробелы в начале
//     убираются; зарезервированные имена Windows (CON, PRN, AUX, NUL, CONIN$, CONOUT$, COM0–9, LPT0–9, в том числе с
//     расширением и с «¹ ² ³») получают приставку «_»; компонент не длиннее 255 знаков (предел NTFS в единицах UTF-16).
//     Папки объекта и контрагента — не длиннее MAX_FOLDER_SEGMENT = 80 знаков: иначе два длинных сегмента съедают весь путь.
//   • Длинный полный путь. Предел Win32 MAX_PATH — 260 знаков вместе с завершающим нулём, то есть 259. Программа
//     докладывает к имени ещё приписки: ` (с портала ДД.ММ.ГГГГ)` (23 знака, ТЗ п. 5.5), ` (ID xxxxxxxx)` (14) и
//     ` (до ДД.ММ.ГГГГ)` (16); Word создаёт рядом `~$`-файл. Поэтому имя файла укорачивается так, чтобы ВЕСЬ путь
//     (корень + папки + имя) не превышал MAX_FULL_PATH = 235 знаков — запас 24 знака на самую длинную приписку.
//     Расширение сохраняется. Если папки сами съели весь запас, имя не короче MIN_NAME_LENGTH знаков: эта граница
//     важнее предела (Node работает с длинными путями через `\\?\` сам; ТЗ допускает именно такой запасной путь).
//   • Устойчивость имён: уже размещённый файл НЕ переименовывается из-за появления или исчезновения соседей.
//     Размещение — «держим, что лежит»: файл остаётся на месте, если его папка и исходное имя не изменились. Прочим
//     (новым, переименованным на портале, перенесённым в другую папку) имя назначается по очереди; занятое имя получает
//     приписку ` (ID <первые 8 знаков id>)`, если и она занята — полный id, затем счётчик.
//   • Сравнение имён без учёта регистра (NTFS сводит имена к верхнему регистру) — одна и та же функция foldKey для
//     планирования и проверок.
import path from 'node:path'
import { formatCalendarDate, formatDate } from './util.js'

export const MAX_COMPONENT = 255
export const MAX_FOLDER_SEGMENT = 80
export const MAX_FULL_PATH = 235
export const MIN_NAME_LENGTH = 24
export const MAX_EXT_LENGTH = 16

export const NO_OBJECT = 'Без объекта'
export const NO_COUNTERPARTY = 'Без контрагента'

// Файлы, которыми владеет программа (ТЗ, п. 5.5: перезаписываются всегда).
export const CARD_FILE = '0. Карточка заявки.md'
export const CORRESPONDENCE_FILE = 'Переписка.md'
export const HISTORY_FILE = 'История изменений.md'
// Раздел «5. Основания и согласования»: папка записи реестра и её описание (этап 6б, ТЗ, п. 5.5).
export const REGISTRY_DIR = '5. Основания и согласования'
export const REGISTRY_RECORD_FILE = '0. Запись реестра.md'
// Записи, которые больше не связаны с заявкой, переносятся сюда по файлам (ничего не удаляется).
export const OLD_LINKS_DIR = 'Прежние связи с реестром'

export const SECTIONS = {
  concept: ['1. Понятийное соглашение'],
  uploads: ['2. Загружаемые документы'],
  chat: ['3. Обсуждение', 'Вложения'],
  revisions: ['9. Редакции'],
}
export const DISCUSSION_DIR = '3. Обсуждение'
export const HISTORY_DIR = '4. История изменений'
export const AI_DIR = '6. Проверка ИИ'
// Папки, которые программа создаёт заранее.
export const SKELETON_DIRS = [SECTIONS.concept[0], SECTIONS.uploads[0], DISCUSSION_DIR, HISTORY_DIR, REGISTRY_DIR, AI_DIR, SECTIONS.revisions[0]]

export const CATEGORY_CONCEPT = 'doc_check_concept_agreement'
export const CATEGORY_CHAT = 'doc_check_chat'

// Тип заявки сервер отдаёт одним из трёх прежних значений; коды новых типов портала встречаются только в истории («Тип документа»).
const TYPE_LABELS = {
  dp: 'ДП', ds: 'ДС', dp_conclusion: 'Заключение ДП',
  check_contract: 'Проверка: договоры', check_sale: 'Проверка: договор реализации', check_ds: 'Проверка: доп. соглашение',
  conclude_dp: 'Заключение: договор подряда', conclude_sale: 'Заключение: договор реализации', conclude_other: 'Заключение: прочие договоры',
}
export const requestTypeLabel = (type) => TYPE_LABELS[type] ?? String(type ?? 'заявка')

// Раздел файла заявки по категории (ТЗ, п. 5.5, таблица).
export const sectionOf = (file) => (file?.category === CATEGORY_CONCEPT ? 'concept' : file?.category === CATEGORY_CHAT ? 'chat' : 'uploads')

// «.md» файлов пакета (files[].md) как отдельные файлы архива. pairOf — ID своего PDF, раздел — по его категории. name — по
// имени PDF на портале; на диске имя берётся от фактического имени PDF (apply.js, pairSpot).
export const pairFiles = (files) => (files ?? []).flatMap((f) => (f.md?.id
  ? [{ id: f.md.id, name: `${f.name}.md`, category: f.category, size: f.md.size, sha256: f.md.sha256 ?? null, uploadedAt: f.md.uploadedAt ?? null, pairOf: f.id }]
  : []))

// ── Санитизация ───────────────────────────────────────────────────────────────────────────────────────────────────
const fromCodes = (codes) => codes.map((c) => String.fromCharCode(c)).join('')
const FORBIDDEN = /[<>:"/\\|?*]/g
// Управляющие знаки C0 и C1, а также знаки, меняющие направление текста (подмена расширения вида «txt.exe»).
const CONTROL = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${fromCodes([0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069])}]`, 'g')
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\xb9\xb2\xb3]|lpt[0-9\xb9\xb2\xb3])$/i

// NTFS сравнивает имена по таблице верхнего регистра, поэтому и здесь — toUpperCase (не toLowerCase).
export const foldKey = (text) => String(text).toUpperCase()

// Обрезка по знакам, не разрывая суррогатные пары.
export function truncate(text, max) {
  if (text.length <= max) return text
  let out = ''
  for (const ch of text) {
    if (out.length + ch.length > max) break
    out += ch
  }
  return out
}

// У «<имя>.pdf.md» расширение составное: приписки « (ID …)», « (до …)» и укорачивание встают перед «.pdf», как у самого PDF,
// и по имени видно, чей это текст.
const PAIR_EXT = '.pdf.md'

// Имя на «основу» и расширение: расширение — последний фрагмент после точки без пробелов, до MAX_EXT_LENGTH знаков
// (или «.pdf.md»); имя, начинающееся с точки (`.gitignore`), расширения не имеет.
export function splitExt(name) {
  if (name.length > PAIR_EXT.length && name.slice(-PAIR_EXT.length).toLowerCase() === PAIR_EXT) {
    return { stem: name.slice(0, -PAIR_EXT.length), ext: name.slice(-PAIR_EXT.length) }
  }
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return { stem: name, ext: '' }
  const ext = name.slice(dot)
  if (ext.length - 1 > MAX_EXT_LENGTH || /\s/.test(ext)) return { stem: name, ext: '' }
  return { stem: name.slice(0, dot), ext }
}

const trimEnds = (text) => text.replace(/^\s+/, '').replace(/[. ]+$/, '')

// Основа не длиннее limit знаков при фиксированном расширении; хвостовые точки и пробелы после обрезки убираются.
function fitStem(stem, ext, limit) {
  const room = Math.max(1, limit - ext.length)
  const cut = trimEnds(truncate(stem, room))
  return `${cut || '_'}${ext}`
}

// Одно имя (файла или папки) по правилам Windows. file=false — папка: расширения нет, точки в середине остаются.
export function sanitizeName(raw, { file = true, max = MAX_COMPONENT } = {}) {
  let name = String(raw ?? '').replace(FORBIDDEN, '_').replace(CONTROL, '_')
  name = trimEnds(name)
  if (!name) name = '_'
  const first = name.split('.')[0].replace(/ +$/, '')
  if (RESERVED.test(first)) name = `_${name}`
  const { stem, ext } = file ? splitExt(name) : { stem: name, ext: '' }
  return name.length > max ? fitStem(stem, ext, max) : name
}

// Приписка перед расширением: «имя (ID 1a2b3c4d).docx».
export function withSuffix(name, suffix, { max = MAX_COMPONENT } = {}) {
  const { stem, ext } = splitExt(name)
  const room = Math.max(1, max - ext.length - suffix.length)
  const cut = trimEnds(truncate(stem, room))
  return `${cut || '_'}${suffix}${ext}`
}

// Имя файла, ушедшего с портала, в «9. Редакции»: «<имя> (до <дата>).<расширение>» (ТЗ, п. 5.6).
export function revisionName(name, goneAt) {
  return withSuffix(sanitizeName(name), ` (до ${formatDate(goneAt) || 'неизвестно'})`)
}

// Имя файла, чтобы весь путь уложился в бюджет: stem укорачивается, расширение остаётся.
export function fitToBudget(name, budget) {
  const limit = Math.max(MIN_NAME_LENGTH, budget)
  if (name.length <= limit) return name
  const { stem, ext } = splitExt(name)
  return fitStem(stem, ext, limit)
}

// Имя с припиской, уложенное в бюджет: укорачивается основа, приписка и расширение остаются.
export const suffixedName = (name, suffix, budget) => withSuffix(name, suffix, { max: Math.max(MIN_NAME_LENGTH, Math.min(MAX_COMPONENT, budget)) })

// Сколько знаков остаётся имени файла в папке `dir` (относительный путь с «/») при корне длиной rootLength.
export const nameBudget = (rootLength, dir) => MAX_FULL_PATH - rootLength - 1 - (dir ? dir.length + 1 : 0)

// ── Папка заявки ──────────────────────────────────────────────────────────────────────────────────────────────────
// Сегменты пути папки заявки от корня: объект, контрагент, «ID <number> — <тип>». warn(event, fields) вызывается, если
// объекта нет в таблице objectFolders (ТЗ, п. 5.1: папка по наименованию из API и предупреждение в журнал).
export function requestFolderSegments(request, objectFolders = {}, warn = () => {}) {
  const object = request?.object ?? null
  let objectFolder = NO_OBJECT
  if (object) {
    const configured = objectFolders[String(object.id ?? '').toLowerCase()]
    if (configured) {
      objectFolder = configured
    } else {
      objectFolder = object.name || NO_OBJECT
      warn('object_folder_missing', { objectId: object.id ?? null, name: object.name ?? null })
    }
  }
  const counterparty = request?.counterparty?.name || NO_COUNTERPARTY
  const folder = `ID ${request?.number} — ${requestTypeLabel(request?.type)}`
  return [
    sanitizeName(objectFolder, { file: false, max: MAX_FOLDER_SEGMENT }),
    sanitizeName(counterparty, { file: false, max: MAX_FOLDER_SEGMENT }),
    sanitizeName(folder, { file: false }),
  ]
}

// Подпись вида записи реестра: `dp` — ДП, `ds_vor` и `ds_extra` — ДС (ТЗ, п. 5.5).
const CONTRACT_KIND_LABELS = { dp: 'ДП', ds_vor: 'ДС', ds_extra: 'ДС' }
export const contractKindLabel = (type) => CONTRACT_KIND_LABELS[type] ?? String(type ?? 'запись')

// Подпись записи реестра: `<ДП | ДС> № <номер> от <ДД.ММ.ГГГГ> (ID <displayId>)`; нет номера — «б/н», нет даты — без « от …».
// Так записи называют карточка заявки и описание записи; имя папки — та же подпись по правилам Windows («/» в имени нельзя,
// поэтому «б/н» превращается в «б_н»).
export function contractLabel(contract, { maxHead = Infinity } = {}) {
  const number = String(contract?.number ?? '').replace(/\s+/g, ' ').trim() || 'б/н'
  const date = formatCalendarDate(contract?.date)
  const tail = `${date && /^\d{2}\.\d{2}\.\d{4}$/.test(date) ? ` от ${date}` : ''} (ID ${contract?.displayId})`
  const head = `${contractKindLabel(contract?.type)} № ${number}`
  return `${maxHead === Infinity ? head : truncate(head, Math.max(8, maxHead - tail.length))}${tail}`
}

// Папка записи реестра в разделе 5 (≤ MAX_FOLDER_SEGMENT знаков; длинный номер укорачивается, дата и ID остаются).
export const registryRecordFolderName = (contract) => sanitizeName(contractLabel(contract, { maxHead: MAX_FOLDER_SEGMENT }), { file: false })

export const joinRel = (...parts) => parts.filter((p) => p !== '' && p !== null && p !== undefined).join('/')
export const dirOfRel = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
export const baseOfRel = (rel) => rel.slice(rel.lastIndexOf('/') + 1)
export const relToAbs = (root, rel, pathMod = path) => pathMod.join(root, ...rel.split('/'))

// ── Назначение имён файлам (устойчивое) ────────────────────────────────────────────────────────────────────────────
// items: [{ id, dir, base, current, placedBase, pinned }], в порядке назначения новых имён:
//   dir          папка, в которой файл должен лежать (относительный путь с «/»)
//   base         желаемое имя (после санитизации, без приписок и укорачивания)
//   current      где файл лежит сейчас (относительный путь) или null
//   placedBase   желаемое имя, из которого получен current (record.base)
//   pinned       файл нельзя двигать (занят, изменён на ПК): он держит своё место независимо от желаемого
// Возвращает Map id -> { rel, base, kept }. «kept» — файл остался на месте.
export function planNames(items, { rootLength = 0 } = {}) {
  const taken = new Map()
  const take = (dir, name) => {
    const key = foldKey(dir)
    if (!taken.has(key)) taken.set(key, new Set())
    taken.get(key).add(foldKey(name))
  }
  const isTaken = (dir, name) => taken.get(foldKey(dir))?.has(foldKey(name)) === true
  const result = new Map()

  // Проход 1: кто лежит на своём месте — остаётся. Эти имена заняты.
  for (const item of items) {
    if (!item.current) continue
    const sameSpot = item.pinned || (foldKey(dirOfRel(item.current)) === foldKey(item.dir) && item.placedBase === item.base)
    if (!sameSpot) continue
    result.set(item.id, { rel: item.current, base: item.pinned ? (item.placedBase ?? item.base) : item.base, kept: true })
    take(dirOfRel(item.current), baseOfRel(item.current))
  }

  // Проход 2: остальным — имя по очереди; занятое получает приписку с ID.
  for (const item of items) {
    if (result.has(item.id)) continue
    const budget = nameBudget(rootLength, item.dir)
    const plain = fitToBudget(item.base, budget)
    const id8 = String(item.id).slice(0, 8)
    const candidates = [plain, suffixedName(item.base, ` (ID ${id8})`, budget), suffixedName(item.base, ` (ID ${item.id})`, budget)]
    let chosen = candidates.find((name) => !isTaken(item.dir, name))
    for (let n = 2; !chosen; n++) {
      const name = suffixedName(item.base, ` (ID ${item.id}) (${n})`, budget)
      if (!isTaken(item.dir, name)) chosen = name
    }
    take(item.dir, chosen)
    result.set(item.id, { rel: joinRel(item.dir, chosen), base: item.base, kept: false })
  }
  return result
}
