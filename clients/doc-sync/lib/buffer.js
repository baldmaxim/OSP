// Буфер — единственная память синхронизации (ТЗ, п. 5.2). Лежит в скрытой папке `<корень>/.sync/`:
//
//   .sync/
//     index.json                      последний принятый индекс и его ETag; пишется ПОСЛЕДНИМ и только когда приняты
//                                     все пакеты цикла (ТЗ, п. 5.3, шаг 9)
//     state.json                      базовый список ID исходной выгрузки (см. «ctx.initial» в cycle.js); отдельно от ETag
//     entities/request-<id>.json      принятое состояние заявки
//     entities/contract-<id>.json     принятое состояние записи реестра
//     checkpoints/<kind>-<id>.json    промежуточная раскладка незавершённого apply (checkpointLayout)
//     doc-sync.lock                   замок одного экземпляра вне Windows (lock.js); в Windows замок — именованный канал
//     parts/<id файла>.part (+ .part.json с ETag ответа)   недокачанный или проверяемый файл (download.js, этап 6а):
//                                     в папку заявки файл переносится только после проверки
//     pending.json                    указатель на сущности и файлы с незавершённой работой (pending.js, шаг 0): не журнал
//                                     операций; пересчитывается из записей, потерянный или повреждённый восстанавливается
//
// Запись сущности:
//   {
//     "format": 1, "kind": "request" | "contract", "id": "<uuid>",
//     "hash": "<хеш пакета, пересчитанный программой>",
//     "acceptedAt": "<время принятия, UTC>",
//     "layoutRev": <целое>,  // счётчик правок раскладки: растёт при каждом принятии пакета (writeEntity) и при updateLayout
//     "marks": { "missingSince": null | "<время, когда ID исчез из индекса>", ...отметки этапа 6 },
//     "layout": { ... },     // локальная раскладка: наполняют apply.js и шаг 0 (см. ниже)
//     "package": { ... }     // принятый пакет в том виде, как получен
//   }
// `layout` наполняют apply.js и шаг 0 (поля записи файла — шапка apply.js): { folder: <путь папки заявки от корня или null>, files:
// { "<fileId>": { path, sha256, size, mtimeMs, state, ... } }, oldFolders: [...] }. Ядро хранит `layout` как непрозрачный
// объект и возвращает его в apply (cycle.js).
//
// Правило отметок (marks) одно везде: marks = { ...прежние, ...возвращённые apply, missingSince } — отметки одного
// цикла переживают следующие; missingSince ведёт только ядро.
//
// Узкий фасад для apply и reconcile (buffer.facade(), он же ctx.buffer в cycle.js) — всё, что нужно этапу 6, и ничего
// лишнего (нельзя принять пакет или сохранить индекс в обход цикла):
//   listEntities(kind?)                      -> [{ kind, id, hash, missingSince, acceptedAt }] по принятым сущностям
//   readEntity(kind, id)                     -> полная запись (с ПРИНЯТОЙ раскладкой) или null
//   readLayout(kind, id)                     -> самая свежая известная раскладка: контрольная точка прерванного apply, если она
//                                               действует, иначе раскладка принятой записи, иначе пустая. reconcile и всё, что
//                                               потом пишет раскладку через updateLayout, должны отталкиваться от неё, а не
//                                               от readEntity(...).layout: иначе файлы, разложенные прерванным apply, будут потеряны
//   listCheckpoints()                        -> [{ kind, id, baseRev, targetHash, layout }] действующие контрольные точки, в том
//                                               числе у сущностей, которых в буфере ещё нет (apply нового пакета прервался, пакет
//                                               не принят, а файлы уже лежат в папке) — их нет в listEntities
//   updateLayout(kind, id, layout, marks)    -> атомарно заменяет layout и дополняет marks у ПРИНЯТОЙ сущности, не меняя
//                                               hash, package и acceptedAt, и увеличивает layoutRev; для шага 0 (отложенные
//                                               переносы, правки на ПК). missingSince через marks не меняется. Контрольная точка
//                                               сущности после этого устаревает (см. ниже). Внутри apply ЭТОЙ ЖЕ сущности вызов
//                                               запрещён (исключение): apply возвращает { layout } или пользуется checkpointLayout
//
// Контрольные точки раскладки. Внутри apply, пока пакет ещё не принят, раскладку фиксирует ctx.checkpointLayout(layout):
// файл checkpoints/<kind>-<id>.json = { baseRev, targetHash, layout }. baseRev — layoutRev принятой записи на момент
// начала apply (0, если записи нет). Следующий apply получает точку в ctx.layout, поэтому уже скачанные и разложенные файлы
// известны. Точка действует, только пока baseRev равен текущему layoutRev: принятие пакета и updateLayout увеличивают
// layoutRev, и точка становится устаревшей — её снимают при первом же чтении с предупреждением checkpoint_stale в журнале.
// Так перенос шага 0 и принятая раскладка не откатываются назад по давней точке, в том числе после обрыва между записью
// сущности и очисткой точки. targetHash — только для журнала и диагностики.
//
// Все записи атомарны: временный файл в той же папке, затем переименование. Записи одной сущности выстроены в
// очередь (updateLayout, checkpointLayout и принятие не обгоняют друг друга). Принятие пакета сверяет layoutRev с тем, что
// был при начале apply: если раскладку изменили в обход правила (updateLayout посреди apply), принятие отказывает, чтобы не
// затереть правку. Оборванная запись оставляет прежний файл нетронутым, а повреждённый или нечитаемый файл сущности
// считается отсутствующим — пакет будет получен заново.
// Ядро держит в памяти только «заголовки» (хеш и отметку) принятых сущностей: сами пакеты читаются по требованию.
import fs from 'node:fs'
import path from 'node:path'
import { execFile as nodeExecFile } from 'node:child_process'
import { CorruptFileError, UUID_RE, HASH_RE, atomicWriteFile, isPlainObject, readJsonFile, removeStaleTemp } from './util.js'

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
  const checkpointsDir = path.join(dir, 'checkpoints')
  const indexFile = path.join(dir, 'index.json')
  const stateFile = path.join(dir, 'state.json')
  const headers = { request: new Map(), contract: new Map() }
  const chains = new Map()
  let loaded = false

  const checkKey = (kind, id) => {
    if (!KINDS.includes(kind) || !UUID_RE.test(String(id))) throw new Error(`Недопустимая сущность буфера: ${kind} ${id}`)
  }
  const entityFile = (kind, id) => {
    checkKey(kind, id)
    return path.join(entitiesDir, `${kind}-${id}.json`)
  }
  const checkpointFile = (kind, id) => {
    checkKey(kind, id)
    return path.join(checkpointsDir, `${kind}-${id}.json`)
  }
  const warn = (event, fields) => log?.warn?.(event, fields)

  // Записи одной сущности идут по очереди: порядок вызовов сохраняется, перезапись не обгоняет предыдущую.
  const serial = (key, fn) => {
    const previous = chains.get(key) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    chains.set(key, run.catch(() => {}))
    return run
  }

  const toHeader = (record) => ({
    hash: record.hash,
    missingSince: record.marks?.missingSince ?? null,
    acceptedAt: record.acceptedAt ?? null,
  })

  async function readEntity(kind, id) {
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
  }

  // Принять пакет: запись сущности целиком, атомарно. Вызывается только после успешных шагов 4–6 цикла.
  // expectRev — layoutRev принятой записи на начало apply (undefined — не сверять): если раскладку успели изменить мимо
  // правил (updateLayout посреди apply), принятие отказывает и ничего не затирает.
  function writeEntity({ kind, id, hash, package: pkg, layout, marks, acceptedAt = new Date().toISOString(), expectRev }) {
    return serial(`${kind}-${id}`, async () => {
      const current = await readEntity(kind, id)
      const currentRev = current?.layoutRev ?? 0
      if (expectRev !== undefined && currentRev !== expectRev) {
        throw new Error(`Раскладка ${kind} ${id} изменена во время apply (правка ${currentRev}, ожидалась ${expectRev}): пакет не принят, чтобы не затереть правку`)
      }
      const record = {
        format: BUFFER_FORMAT, kind, id, hash, acceptedAt,
        layoutRev: currentRev + 1,
        marks: { ...emptyMarks(), ...(marks ?? {}) },
        layout: layout ?? emptyLayout(),
        package: pkg,
      }
      await atomicWriteFile(entityFile(kind, id), JSON.stringify(record), { fsp })
      headers[kind].set(id, toHeader(record))
      return record
    })
  }

  // Заменить раскладку и дополнить отметки принятой сущности, не меняя hash, package и acceptedAt. Увеличивает layoutRev.
  function updateLayout(kind, id, layout, marks) {
    return serial(`${kind}-${id}`, async () => {
      if (layout !== undefined && layout !== null && !isPlainObject(layout)) throw new Error('Раскладка должна быть объектом')
      const record = await readEntity(kind, id)
      if (!record) throw new Error(`Сущности ${kind} ${id} нет в буфере: раскладку можно менять только у принятой`)
      const extra = { ...(marks ?? {}) }
      delete extra.missingSince
      const next = { ...record, layoutRev: (record.layoutRev ?? 0) + 1, layout: layout ?? record.layout, marks: { ...emptyMarks(), ...(record.marks ?? {}), ...extra } }
      await atomicWriteFile(entityFile(kind, id), JSON.stringify(next), { fsp })
      headers[kind].set(id, toHeader(next))
      return next
    })
  }

  // Промежуточная раскладка внутри apply: переживает обрыв. baseRev — layoutRev принятой записи на начало apply (0, если её
  // нет); targetHash — хеш пакета, который принимается (для журнала).
  function checkpointLayout(kind, id, layout, { baseRev = 0, targetHash = null } = {}) {
    return serial(`${kind}-${id}`, async () => {
      if (!isPlainObject(layout)) throw new Error('Раскладка должна быть объектом')
      if (!Number.isInteger(baseRev) || baseRev < 0) throw new Error('baseRev — неотрицательное целое')
      await fsp.mkdir(checkpointsDir, { recursive: true })
      await atomicWriteFile(checkpointFile(kind, id), JSON.stringify({ format: BUFFER_FORMAT, kind, id, baseRev, targetHash, layout }), { fsp })
    })
  }

  async function readCheckpoint(kind, id) {
    try {
      const data = await readJsonFile(checkpointFile(kind, id), { fsp })
      return data && isPlainObject(data.layout) ? data : null
    } catch (err) {
      if (err instanceof CorruptFileError) return null
      throw err
    }
  }

  const clearCheckpoint = (kind, id) => serial(`${kind}-${id}`, () => fsp.rm(checkpointFile(kind, id), { force: true }))

  // Действующая контрольная точка сущности или null. Устаревшую (baseRev не равен layoutRev записи) снимает с предупреждением.
  async function validCheckpoint(kind, id, record) {
    const point = await readCheckpoint(kind, id)
    if (!point) return null
    const rev = record?.layoutRev ?? 0
    if (point.baseRev === rev) return point
    warn('checkpoint_stale', { kind, id, baseRev: point.baseRev ?? null, layoutRev: rev, targetHash: point.targetHash ?? null })
    await clearCheckpoint(kind, id)
    return null
  }

  // Самая свежая известная раскладка: действующая контрольная точка прерванного apply, иначе раскладка принятой записи,
  // иначе пустая.
  async function freshestLayout(kind, id, record) {
    const point = await validCheckpoint(kind, id, record)
    return point ? point.layout : (record?.layout ?? emptyLayout())
  }

  const readLayout = async (kind, id) => freshestLayout(kind, id, await readEntity(kind, id))

  async function listCheckpoints() {
    let names = []
    try {
      names = await fsp.readdir(checkpointsDir)
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
    const out = []
    for (const name of names.sort()) {
      const match = ENTITY_FILE_RE.exec(name)
      if (!match) continue
      const [, kind, id] = match
      const point = await validCheckpoint(kind, id, await readEntity(kind, id))
      if (point) out.push({ kind, id, baseRev: point.baseRev, targetHash: point.targetHash ?? null, layout: point.layout })
    }
    return out
  }

  return {
    dir,
    entitiesDir,
    checkpointsDir,
    indexFile,
    stateFile,
    readEntity,
    writeEntity,
    updateLayout,
    checkpointLayout,
    clearCheckpoint,
    freshestLayout,
    readLayout,
    listCheckpoints,

    // Создаёт папки, скрывает .sync в Windows и убирает следы оборванных записей. Вызывать под замком.
    async init() {
      const fresh = await fsp.stat(dir).then(() => false, () => true)
      await fsp.mkdir(entitiesDir, { recursive: true })
      await fsp.mkdir(checkpointsDir, { recursive: true })
      if (fresh) await hideDirectory(dir, { platform, execFile })
    },

    async cleanTemp() {
      const removed = (await removeStaleTemp(dir, { fsp })) + (await removeStaleTemp(entitiesDir, { fsp })) + (await removeStaleTemp(checkpointsDir, { fsp }))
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

    // Базовый список исходной выгрузки: { baseline: { requests: [id], contracts: [id] } | null, baselineDone }.
    // Нет файла или он повреждён — baseline null (следующий индекс станет базовым, как при восстановлении буфера).
    async loadState() {
      let data = null
      try {
        data = await readJsonFile(stateFile, { fsp })
      } catch (err) {
        if (!(err instanceof CorruptFileError)) throw err
        warn('buffer_state_corrupt', { file: 'state.json' })
      }
      const ids = (list) => (Array.isArray(list) ? list.filter((id) => UUID_RE.test(String(id))) : [])
      const base = data?.baseline
      return {
        baseline: base && typeof base === 'object' ? { requests: ids(base.requests), contracts: ids(base.contracts) } : null,
        baselineDone: data?.baselineDone === true,
      }
    },

    async saveState({ baseline, baselineDone }) {
      await atomicWriteFile(stateFile, JSON.stringify({ format: BUFFER_FORMAT, baseline, baselineDone: baselineDone === true }), { fsp })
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

    // Сохранённому ETag можно верить, только если для каждого ID индекса есть принятая сущность (папку .sync не тронули
    // снаружи) и ни у одного из них нет отметки «нет на портале»: иначе при возвращении портала к тому же индексу ответ 304
    // навсегда оставил бы ложную отметку.
    consistentWith(index) {
      if (!loaded || !index) return false
      const ok = (kind, item) => {
        const header = headers[kind].get(item.id)
        return header !== undefined && !header.missingSince
      }
      return (index.requests ?? []).every((item) => ok('request', item)) && (index.contracts ?? []).every((item) => ok('contract', item))
    },

    // Узкий фасад для apply и reconcile (см. шапку файла).
    facade() {
      const listEntities = (kind) => {
        if (!loaded) throw new Error('Буфер не прочитан (load)')
        if (kind !== undefined && !KINDS.includes(kind)) throw new Error(`Неизвестный вид сущности: ${kind}`)
        const out = []
        for (const k of kind ? [kind] : KINDS) {
          for (const [id, h] of headers[k]) out.push({ kind: k, id, hash: h.hash, missingSince: h.missingSince, acceptedAt: h.acceptedAt })
        }
        return out.sort((a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : 1) : a.kind < b.kind ? -1 : 1))
      }
      return Object.freeze({ listEntities, readEntity, readLayout, listCheckpoints, updateLayout })
    },
  }
}
