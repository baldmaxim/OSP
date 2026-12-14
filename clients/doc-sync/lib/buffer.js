// Буфер — единственная память синхронизации (ТЗ, п. 5.2). Лежит в скрытой папке `<корень>/.sync/`:
//
//   .sync/
//     index.json                      последний принятый индекс и его ETag; пишется ПОСЛЕДНИМ и только когда приняты
//                                     все пакеты цикла (ТЗ, п. 5.3, шаг 9)
//     entities/request-<id>.json      принятое состояние заявки
//     entities/contract-<id>.json     принятое состояние записи реестра
//     doc-sync.lock                   замок одного экземпляра (lock.js)
//     pending.json, *.part            желаемое состояние и недокачанные файлы — этап 6
//
// Запись сущности:
//   {
//     "format": 1, "kind": "request" | "contract", "id": "<uuid>",
//     "hash": "<хеш пакета, пересчитанный программой>",
//     "acceptedAt": "<время принятия, UTC>",
//     "marks": { "missingSince": null | "<время, когда ID исчез из индекса>" },   // «Нет на портале с <дата>»
//     "layout": { ... },     // локальная раскладка: заготовка структуры, наполняет этап 6 (см. ниже)
//     "package": { ... }     // принятый пакет в том виде, как получен
//   }
// `layout` по замыслу этапа 6: { folder: <путь папки заявки или null>, files: { "<fileId>": { path, sha256, size,
// mtimeMs, state } } }. Ядро хранит `layout` как непрозрачный объект и возвращает его в apply (cycle.js).
//
// Все записи атомарны: временный файл в той же папке, затем переименование. Оборванная запись оставляет прежний файл
// нетронутым, а повреждённый или нечитаемый файл сущности считается отсутствующим — пакет будет получен заново.
// Ядро держит в памяти только «заголовки» (хеш и отметку) принятых сущностей: сами пакеты читаются по требованию.
import fs from 'node:fs'
import path from 'node:path'
import { execFile as nodeExecFile } from 'node:child_process'
import { CorruptFileError, UUID_RE, HASH_RE, atomicWriteFile, readJsonFile, removeStaleTemp } from './util.js'

export const BUFFER_FORMAT = 1
export const KINDS = ['request', 'contract']
const ENTITY_FILE_RE = /^(request|contract)-([0-9a-f-]{36})\.json$/

export const emptyLayout = () => ({ folder: null, files: {} })
export const emptyMarks = () => ({ missingSince: null })

// Папка .sync скрывается в Windows. Точка в имени скрывает её только в Unix-подобных системах.
export function hideDirectory(dir, { platform = process.platform, execFile = nodeExecFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(false)
  return new Promise((resolve) => {
    try {
      execFile('attrib', ['+H', dir], { windowsHide: true }, (err) => resolve(!err))
    } catch {
      resolve(false)
    }
  })
}

export function createBuffer({ root, fsp = fs.promises, log = null, platform = process.platform, execFile } = {}) {
  if (!root) throw new Error('Не указан корень архива')
  const dir = path.join(root, '.sync')
  const entitiesDir = path.join(dir, 'entities')
  const indexFile = path.join(dir, 'index.json')
  const headers = { request: new Map(), contract: new Map() }
  let loaded = false

  const entityFile = (kind, id) => {
    if (!KINDS.includes(kind) || !UUID_RE.test(String(id))) throw new Error(`Недопустимая сущность буфера: ${kind} ${id}`)
    return path.join(entitiesDir, `${kind}-${id}.json`)
  }
  const warn = (event, fields) => log?.warn?.(event, fields)

  const toHeader = (record) => ({
    hash: record.hash,
    missingSince: record.marks?.missingSince ?? null,
    acceptedAt: record.acceptedAt ?? null,
  })

  return {
    dir,
    entitiesDir,
    indexFile,

    // Создаёт папки, скрывает .sync в Windows и убирает следы оборванных записей. Вызывать под замком.
    async init() {
      const fresh = await fsp.stat(dir).then(() => false, () => true)
      await fsp.mkdir(entitiesDir, { recursive: true })
      if (fresh) await hideDirectory(dir, { platform, execFile })
    },

    async cleanTemp() {
      const removed = (await removeStaleTemp(dir, { fsp })) + (await removeStaleTemp(entitiesDir, { fsp }))
      if (removed) log?.info?.('buffer_temp_removed', { count: removed })
      return removed
    },

    // Читает index.json. Нет файла или он повреждён — null: тогда запрос индекса идёт без If-None-Match.
    async loadIndex() {
      try {
        const data = await readJsonFile(indexFile, { fsp })
        if (!data || data.format !== BUFFER_FORMAT || typeof data.index !== 'object' || data.index === null) return null
        return { etag: typeof data.etag === 'string' ? data.etag : null, index: data.index, savedAt: data.savedAt ?? null }
      } catch (err) {
        if (err instanceof CorruptFileError) {
          warn('buffer_index_corrupt', { file: 'index.json' })
          return null
        }
        throw err
      }
    },

    // Индекс и ETag — последний шаг цикла (ТЗ, п. 5.3, шаг 9).
    async saveIndex({ etag, index, savedAt = new Date().toISOString() }) {
      await atomicWriteFile(indexFile, JSON.stringify({ format: BUFFER_FORMAT, etag: etag ?? null, savedAt, index }), { fsp })
    },

    // Один проход по сущностям: заполняет заголовки в памяти. Повреждённые файлы пропускаются (будут получены заново).
    async load() {
      headers.request.clear()
      headers.contract.clear()
      let names = []
      try {
        names = await fsp.readdir(entitiesDir)
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err
      }
      for (const name of names) {
        const match = ENTITY_FILE_RE.exec(name)
        if (!match) continue
        const [, kind, id] = match
        try {
          const record = await readJsonFile(path.join(entitiesDir, name), { fsp })
          if (!record || record.id !== id || record.kind !== kind || !HASH_RE.test(String(record.hash))) throw new CorruptFileError(name)
          headers[kind].set(id, toHeader(record))
        } catch (err) {
          if (!(err instanceof CorruptFileError)) throw err
          warn('buffer_entity_corrupt', { kind, id })
        }
      }
      loaded = true
      return { requests: headers.request.size, contracts: headers.contract.size }
    },

    // Заголовок принятой сущности: { hash, missingSince, acceptedAt } или undefined.
    header(kind, id) {
      if (!loaded) throw new Error('Буфер не прочитан (load)')
      return headers[kind].get(id)
    },
    ids(kind) {
      if (!loaded) throw new Error('Буфер не прочитан (load)')
      return [...headers[kind].keys()]
    },
    get size() {
      return headers.request.size + headers.contract.size
    },

    // Каждый ID индекса имеет принятую сущность: иначе сохранённому ETag верить нельзя (папку .sync тронули снаружи).
    consistentWith(index) {
      if (!loaded || !index) return false
      return (index.requests ?? []).every((item) => headers.request.has(item.id)) && (index.contracts ?? []).every((item) => headers.contract.has(item.id))
    },

    async readEntity(kind, id) {
      try {
        const record = await readJsonFile(entityFile(kind, id), { fsp })
        if (!record || record.id !== id || record.kind !== kind) return null
        return record
      } catch (err) {
        if (err instanceof CorruptFileError) {
          warn('buffer_entity_corrupt', { kind, id })
          return null
        }
        throw err
      }
    },

    // Принять пакет: запись сущности целиком, атомарно. Вызывается только после успешных шагов 4–6 цикла.
    async writeEntity({ kind, id, hash, package: pkg, layout, marks, acceptedAt = new Date().toISOString() }) {
      const record = {
        format: BUFFER_FORMAT, kind, id, hash, acceptedAt,
        marks: { ...emptyMarks(), ...(marks ?? {}) },
        layout: layout ?? emptyLayout(),
        package: pkg,
      }
      await atomicWriteFile(entityFile(kind, id), JSON.stringify(record), { fsp })
      headers[kind].set(id, toHeader(record))
      return record
    },
  }
}
