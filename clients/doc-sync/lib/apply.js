// `apply` для заявок: шаги 4–6 цикла (ТЗ, п. 5.3) — сравнить пакет с локальным состоянием, скачать новые файлы, разложить
// по папкам, обновить карточку, переписку и историю. Подключается в runner.js фабрикой makeApply (интерфейс — шапка cycle.js).
// Те же функции (settleRequest) использует шаг 0 (reconcile.js): он «заново применяет» принятый пакет к локальному диску.
//
// ── Запись файла в раскладке (layout.files[<id файла>]) ───────────────────────────────────────────────────────────────
//   layout = { folder: '<объект>/<контрагент>/ID 1051 — ДС' | null,   папка заявки от корня архива, «/»
//              files: { '<id>': FileRecord },
//              oldFolders: ['…'],      прежние папки заявки, из которых ещё не всё перенесено (удаляются, когда опустеют)
//              registry: { '<id записи>': { name } },  записи реестра, показанные в разделе «5. Основания и согласования»
//                                      (name — имя папки записи); их файлы лежат в files с признаком reg: '<id записи>'
//              pendingTrees: [{ from, to }],  папки внутри заявки, которые ещё нужно перенести по файлам (запись реестра
//                                      сменила имя или отвязана от заявки)
//              ownedPending: true }    «0. Карточка заявки.md» и другие файлы программы были заняты — дописать на шаге 0
//   FileRecord = {
//     name, category, section        имя на портале, категория, раздел ('concept' | 'uploads' | 'chat' | 'registry') по последнему пакету
//     base                           желаемое имя, из которого получен path (после санитизации, без приписок): сравнивается
//                                    с новым желаемым, чтобы заметить переименование на портале
//     path                           где файл лежит СЕЙЧАС (от корня архива, «/») или null, если байтов в папке нет
//     size, mtimeMs, sha256          байты С ПОРТАЛА: размер, время изменения и SHA-256 полученных байтов (посчитан программой;
//                                    при `sha256: null` в пакете запоминается здесь). У файла, изменённого на ПК, это сведения
//                                    об ОРИГИНАЛЕ, а последние размер и время изменения правки сотрудника — в `pc`
//     declared                       SHA-256 из пакета на момент решения (или null)
//     etag                           ETag объекта при скачивании (null — копия с локального файла)
//     state                          'ok'                  байты получены и проверены
//                                    'hash-mismatch'       байты сохранены, отпечаток не совпал с заявленным (конечное состояние;
//                                                          поле mismatch: 'sha256' | 'size'); новая загрузка — только при смене
//                                                          declared в пакете или ETag объекта
//                                    'changed-in-storage'  409: объект в хранилище изменён, байтов нет
//                                    'missing-in-storage'  410: объекта в хранилище нет, байтов нет
//                                    'not-found'           404: файла из пакета нет на портале, пакет нужно перечитать
//                                    'server-error'        5xx или неожиданный ответ на этот файл после повторов: байтов нет
//     nextTryAt                      ISO: не раньше этого времени пробовать скачать снова (409 — сразу, 410 и 404 — через сутки,
//                                    5xx — через 15 минут); у файла с байтами это повтор неудавшейся замены
//     goneAt                         ISO: когда файл исчез из пакета (удалён или заменён на портале); тогда путь — в «9. Редакции»
//     modifiedOnPc, pc               файл изменён сотрудником (не перезаписывается и не служит источником копии); pc — размер и
//                                    время изменения его правки. originalAt/originalPath — оригинал с портала рядом
//     pendingMove, pendingSince      файл ждёт переноса (занят или остался в прежней папке; у изменённого на ПК — стоит не под тем
//                                    именем, которое теперь на портале); с какого времени есть незавершённая работа
//     movingTo, placingTo(+Sha, Size) запись о намерении ДО rename: после обрыва по ней узнают, что файл уже перенесён
//     originalPlacingTo(+Sha, Size)  то же для оригинала рядом с правкой: после обрыва лежащий оригинал принимается без загрузки;
//                                    потерянный буфер: оригинал опознаётся по имени « (с портала …)» и SHA-256 (findOriginalBeside)
//     motw, motwTargets, motwTryAt   метку «из интернета» записать не удалось (motw: false): какие пути (path, originalPath) и
//                                    когда повторить (раз в сутки, на шаге 0)
//     replacePending                 замена байтов отложена (файл занят), готовый .part ждёт в .sync/parts
//     etagCheckAt                    когда в последний раз сверяли ETag объекта у файла в состоянии 'hash-mismatch'
//     pairOf                         это «.md» к PDF с этим ID (files[].md пакета). У него name — имя от фактического имени PDF
//                                    на диске, а не от имени на портале; место считается после того, как встал PDF
//     reg, unlinked                  файл записи реестра (id записи); запись больше не связана с заявкой — папка переносится
//                                    в «9. Редакции\\Прежние связи с реестром», запись файла остаётся (путь в архиве связей):
//                                    файл служит источником копии по SHA-256 и возвращается на место при повторной связи
//   }
// Желаемое положение не хранится: оно каждый раз вычисляется по пакету и настройкам (layout.js, planNames), поэтому записи не
// устаревают.
//
// Правила, которые держит apply (и шаг 0):
//   • «.md» лежит рядом со своим PDF и называется «<имя PDF на диске>.md», поэтому идёт вторым проходом: сначала переносятся и
//     скачиваются обычные файлы, потом пары (planPairs). Ушедший с портала вместе с PDF — в «9. Редакции» под его именем.
//   • Из-за изменений на портале ничего локального не удаляется. Исчезнувший с портала файл переносится в «9. Редакции» под
//     именем `<имя> (до <дата>).<расширение>`. Удаляются только свои .part и пустые папки, которые программа освободила сама.
//   • НИКОГДА не писать поверх файла. Новые байты ложатся на свободное имя (freeRel); замена файла, байты которого не менялись
//     на ПК, — прежние байты уходят в «9. Редакции» как `<имя> (до <дата>)`; изменённый на ПК остаётся как есть, новые байты —
//     рядом ` (с портала <дата>)`; занятый — отметка pendingMove, готовый .part ждёт (повторной загрузки не будет).
//   • Папка заявки при смене объекта, контрагента, типа или имени папки объекта переезжает целиком, по файлам (relocateTree),
//     включая изменённые на ПК файлы, файлы сотрудников и всё созданное программой; ни один файл не перезаписывается (занято
//     имя — приписка); занятые остаются с отметкой и переносятся на шаге 0; прежняя папка удаляется, когда опустела.
//   • Сбой одного файла с 409, 410, 404, 5xx или несовпадением хеша пакет принять не мешает (ТЗ, п. 5.3). Сетевые сбои портала
//     целиком пробрасываются: пакет не принимается, следующий цикл продолжит с места обрыва (.part, контрольные точки).
//   • Контрольная точка раскладки пишется после каждого файла и каждого переноса, а перед rename — запись о намерении
//     (movingTo, placingTo): после обрыва уже лежащий на месте файл принимается без скачивания и без дублей « (ID …)».
//   • apply идемпотентен: повтор на том же пакете ничего не качает, не переименовывает и не переписывает файлы.
import fs from 'node:fs'
import path from 'node:path'
import { formatDate, isPlainObject, throwIfAborted } from './util.js'
import { ApiAuthError, ApiError } from './api.js'
import { BUSY_CODES, createDownloader, hashFile } from './download.js'
import {
  CARD_FILE, CORRESPONDENCE_FILE, DISCUSSION_DIR, HISTORY_DIR, HISTORY_FILE, OLD_LINKS_DIR, REGISTRY_DIR, REGISTRY_RECORD_FILE, SECTIONS, SKELETON_DIRS,
  baseOfRel, dirOfRel, foldKey, joinRel, nameBudget, pairFiles, planNames, registryRecordFolderName, requestFolderSegments, revisionName,
  sanitizeName, sectionOf, splitExt, suffixedName, withSuffix,
} from './layout.js'
import { markFromInternet } from './motw.js'
import { ETAG_CHECK_MS, buildPointer, entityItems, fileReasons, layoutReasons, pointerText, writePointer } from './pending.js'
import { createRegistryIndex, renderRegistryRecord } from './registry.js'
import { renderCard, renderCorrespondence, renderHistory, writeIfChanged } from './render.js'

const HOUR = 3600 * 1000
export { ETAG_CHECK_MS }
const MOTW_RETRY_MS = 24 * HOUR
export const GONE_RETRY_MS = { 'missing-in-storage': 24 * HOUR, 'changed-in-storage': 0, 'not-found': 24 * HOUR, 'server-error': HOUR / 4 }
const BUSY = BUSY_CODES
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// «5. Основания и согласования/<запись>/0. Запись реестра.md» — описание записи, принадлежащее программе.
const REGISTRY_RECORD_RE = new RegExp(`^${escapeRe(foldKey(REGISTRY_DIR))}/[^/]+/${escapeRe(foldKey(REGISTRY_RECORD_FILE))}$`)

export function normalizeLayout(raw) {
  const layout = isPlainObject(raw) ? structuredClone(raw) : {}
  if (typeof layout.folder !== 'string') layout.folder = null
  if (!isPlainObject(layout.files)) layout.files = {}
  if (!Array.isArray(layout.oldFolders)) layout.oldFolders = []
  if (!Array.isArray(layout.pendingTrees)) layout.pendingTrees = []
  if (!isPlainObject(layout.registry)) layout.registry = {}
  return layout
}

const byUpload = (a, b) => {
  const x = a.uploadedAt ?? ''
  const y = b.uploadedAt ?? ''
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

async function runPool(jobs, size, worker) {
  let next = 0
  let failure = null
  const lanes = Array.from({ length: Math.min(size, jobs.length) }, async () => {
    while (!failure) {
      const job = jobs[next++]
      if (!job) return
      try {
        await worker(job)
      } catch (err) {
        failure ??= err
      }
    }
  })
  await Promise.all(lanes)
  if (failure) throw failure
}

// Сбой самого файла (5xx после повторов и неожиданный ответ), а не портала целиком (сеть, 429, 503): пакет принимается, файл
// помечается «сбой сервера» и повторяется на шаге 0. 401 и 403 без кода ключа (ответ прокси) цикл прерывают — как раньше.
const isFileFailure = (err) => err instanceof ApiError && !(err instanceof ApiAuthError)
  && (err.kind === 'server' || (err.kind === 'unexpected' && err.status !== 401 && err.status !== 403))

// Один движок на процесс: общий ограничитель скачиваний и карта «SHA-256 → файл» для повторного использования.
const engines = new WeakMap()
export function engineFor(deps, extra = {}) {
  let engine = engines.get(deps.api)
  if (!engine) {
    engine = createEngine(deps, extra)
    engines.set(deps.api, engine)
  }
  return engine
}
export const makeApply = (deps, extra) => engineFor(deps, extra).apply

export function createEngine({ api, log, config }, { fsp = fs.promises, platform = process.platform, hash = hashFile, pause, readStream } = {}) {
  const root = config.root
  const syncDir = path.join(root, '.sync')
  const rootLength = root.length
  const downloader = createDownloader({ api, syncDir, log, limit: config.downloads ?? 4, fsp, readStream })
  const abs = (rel) => path.join(root, ...rel.split('/'))
  const warned = new Set()
  const warnOnce = (event, fields) => {
    const key = `${event}:${JSON.stringify(fields)}`
    if (warned.has(key)) return
    warned.add(key)
    log.warn(event, fields)
  }
  const statOrNull = (rel) => fsp.stat(abs(rel)).then((st) => st, (err) => { if (err?.code === 'ENOENT') return null; throw err })
  const exists = (rel) => fsp.lstat(abs(rel)).then(() => true, (err) => { if (err?.code === 'ENOENT') return false; throw err })
  // Метка «из интернета» (motw.js). true — записана или не нужна (не Windows, настройка выключена); false — запись не удалась:
  // у записи файла ставится motw: false, шаг 0 повторит раз в сутки.
  const motwOn = config.markOfTheWeb !== false && platform === 'win32'
  const markWeb = async (rel) => !motwOn || (await markFromInternet(abs(rel), { enabled: true, platform, fsp, log }))
  const flagMotw = (rec, field, nowIso) => {
    rec.motw = false
    rec.motwTargets = [...new Set([...(rec.motwTargets ?? []), field])]
    rec.motwTryAt = new Date(Date.parse(nowIso) + MOTW_RETRY_MS).toISOString()
  }
  const hashRel = (rel, signal) => hash(abs(rel), { signal })

  // ── Локальные файлы ───────────────────────────────────────────────────────────────────────────────────────────────
  // Кандидаты на имя файла: желаемое, приписка с первыми 8 знаками ID, приписка с полным ID.
  function candidateRels(plannedRel, id, base) {
    const dir = dirOfRel(plannedRel)
    const budget = nameBudget(rootLength, dir)
    return [baseOfRel(plannedRel), suffixedName(base, ` (ID ${String(id).slice(0, 8)})`, budget), suffixedName(base, ` (ID ${id})`, budget)]
      .map((name) => joinRel(dir, name))
  }

  // Свободное имя на диске: желаемое, иначе с припиской ID (посторонний файл с таким именем не затираем).
  async function freeRel(planned, id, base, currentRel = null) {
    const dir = dirOfRel(planned)
    const budget = nameBudget(rootLength, dir)
    for (const rel of candidateRels(planned, id, base)) {
      if ((currentRel && foldKey(rel) === foldKey(currentRel)) || !(await exists(rel))) return rel
    }
    for (let n = 2; ; n++) {
      const rel = joinRel(dir, suffixedName(base, ` (ID ${id}) (${n})`, budget))
      if (!(await exists(rel))) return rel
    }
  }

  // Свободное имя с произвольной припиской (оригинал рядом, перенос папки).
  async function freeNamed(dirRel, name, tag) {
    const budget = nameBudget(rootLength, dirRel)
    for (const candidate of [name, suffixedName(name, ` (${tag})`, budget)]) {
      const rel = joinRel(dirRel, candidate)
      if (!(await exists(rel))) return rel
    }
    for (let n = 2; ; n++) {
      const rel = joinRel(dirRel, suffixedName(name, ` (${tag}) (${n})`, budget))
      if (!(await exists(rel))) return rel
    }
  }

  // Есть ли среди кандидатов файл с нужным содержимым (размер и SHA-256), и стоит ли под желаемым именем другой файл.
  async function findOnDisk(rels, { sha256, size }, signal) {
    let plainDiffers = false
    for (const [index, rel] of rels.entries()) {
      const st = await statOrNull(rel)
      if (!st || !st.isFile()) continue
      let same = false
      if (!(Number.isFinite(size) && st.size !== size) && sha256) {
        try {
          same = (await hashRel(rel, signal)).sha256 === sha256
        } catch (err) {
          if (!BUSY.has(err?.code) && err?.code !== 'ENOENT') throw err
        }
      }
      if (same) return { same: rel, st, plainDiffers }
      if (index === 0) plainDiffers = true
    }
    return { same: null, st: null, plainDiffers }
  }

  const sameStat = (st, seen) => seen && st.size === seen.size && Math.floor(st.mtimeMs) === Math.floor(seen.mtimeMs)

  // Файл на месте или правка сотрудника (ТЗ, п. 5.5): размер и время изменения как в записи — файл не тронут, иначе решает
  // SHA-256. Возвращает 'ok' | 'missing' | 'modified' | 'busy' (занят — хеш посчитать нельзя). Сама ставит и снимает
  // modifiedOnPc и запоминает в pc последние размер и время правки, чтобы не хешировать её каждый цикл.
  async function inspectLocal(rec) {
    let st
    try {
      st = await fsp.stat(abs(rec.path))
    } catch (err) {
      if (err?.code === 'ENOENT') return 'missing'
      if (BUSY.has(err?.code)) return 'busy'
      throw err
    }
    if (sameStat(st, rec.modifiedOnPc ? rec.pc : rec)) return rec.modifiedOnPc ? 'modified' : 'ok'
    let actual
    try {
      actual = await hashRel(rec.path)
    } catch (err) {
      if (err?.code === 'ENOENT') return 'missing'
      if (BUSY.has(err?.code)) return 'busy'
      throw err
    }
    if (actual.sha256 === rec.sha256) {
      // Совпал с оригиналом (в том числе правку сотрудник откатил): файл снова «на портале».
      rec.size = st.size
      rec.mtimeMs = st.mtimeMs
      delete rec.modifiedOnPc
      delete rec.pc
      return 'ok'
    }
    rec.modifiedOnPc = true
    rec.pc = { size: st.size, mtimeMs: st.mtimeMs }
    return 'modified'
  }

  // Перенос файла. Занятый файл Windows (EBUSY, EPERM, EACCES) — не ошибка: 'busy', повторит шаг 0.
  async function moveFile(fromRel, toRel) {
    await fsp.mkdir(path.dirname(abs(toRel)), { recursive: true })
    try {
      await fsp.rename(abs(fromRel), abs(toRel))
      return 'moved'
    } catch (err) {
      if (BUSY.has(err?.code)) return 'busy'
      throw err
    }
  }

  // Пустая папка и пустые родители выше (но не корень архива). Не пустую папку не трогаем.
  async function pruneFolder(rel) {
    try {
      await fsp.rmdir(abs(rel))
    } catch (err) {
      if (err?.code === 'ENOENT') { /* уже нет */ } else if (['ENOTEMPTY', 'EEXIST', 'EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) return false
      else throw err
    }
    for (let parent = dirOfRel(rel); parent; parent = dirOfRel(parent)) {
      try {
        await fsp.rmdir(abs(parent))
      } catch {
        break
      }
    }
    return true
  }

  // Перенос папки по файлам (ТЗ, п. 5.5): всё содержимое — файлы заявки, файлы сотрудников, изменённые на ПК, созданное
  // программой — переезжает на то же место внутри новой папки. Ни один файл не перезаписывается: занятое имя получает
  // приписку. Файлы, принадлежащие программе (isOwned: карточка, переписка, история, описание записи реестра), перезаписываются
  // в новом месте. Занятые (EBUSY, EPERM, EACCES) остаются, о них сообщает result.busy. Опустевшие папки снимаются, в том числе
  // пустые папки сотрудника: их тоже переносят (создают на новом месте). rec-ы раскладки получают новый путь сразу, а перед
  // rename — запись movingTo и контрольная точка (persist).
  // conflictTag — приписка файла без записи в раскладке, если его имя в новом месте занято (по умолчанию «из прежней папки»).
  async function relocateTree(fromRel, toRel, { layout, persist, isOwned = () => false, conflictTag = 'из прежней папки', signal }) {
    const result = { moved: 0, busy: 0 }
    if (foldKey(fromRel) === foldKey(toRel) || foldKey(toRel).startsWith(`${foldKey(fromRel)}/`)) return result
    // Файлы раскладки и оригиналы рядом с изменёнными (originalPath) получают новый путь вместе с переносом.
    const tracked = new Map()
    for (const [id, rec] of Object.entries(layout.files)) {
      if (rec.path) tracked.set(foldKey(rec.path), { id, rec, field: 'path' })
      if (rec.originalPath) tracked.set(foldKey(rec.originalPath), { id, rec, field: 'originalPath' })
    }

    async function walk(fromDir, toDir, relInside) {
      let entries
      try {
        entries = await fsp.readdir(abs(fromDir), { withFileTypes: true })
      } catch (err) {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return
        throw err
      }
      await fsp.mkdir(abs(toDir), { recursive: true })
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        throwIfAborted(signal)
        const from = joinRel(fromDir, entry.name)
        const inside = joinRel(relInside, entry.name)
        if (entry.isDirectory()) {
          await walk(from, joinRel(toDir, entry.name), inside)
          try {
            await fsp.rmdir(abs(from))
          } catch (err) {
            if (!['ENOTEMPTY', 'EEXIST', 'EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(err?.code)) throw err
          }
          continue
        }
        const known = tracked.get(foldKey(from))
        let to = joinRel(toDir, entry.name)
        if (await exists(to)) {
          if (!isOwned(inside)) to = await freeNamed(toDir, entry.name, known ? `ID ${String(known.id).slice(0, 8)}` : conflictTag)
        }
        const journaled = known?.field === 'path'
        if (journaled) {
          known.rec.movingTo = to
          await persist()
        }
        try {
          await fsp.rename(abs(from), abs(to))
        } catch (err) {
          if (journaled) delete known.rec.movingTo
          if (BUSY.has(err?.code)) {
            result.busy++
            if (journaled) known.rec.pendingMove = true
            continue
          }
          throw err
        }
        result.moved++
        if (known) {
          known.rec[known.field] = to
          delete known.rec.movingTo
          tracked.delete(foldKey(from))
          tracked.set(foldKey(to), known)
          log.info('file_moved', { fileId: known.id })
        }
      }
    }
    await walk(fromRel, toRel, '')
    if (result.moved) await persist()
    return result
  }

  // ── Повторное использование по SHA-256 ────────────────────────────────────────────────────────────────────────────
  // Карта «SHA-256 → ссылки на файлы» строится один раз за процесс из буфера и дополняется по ходу. Путь в ней не
  // хранится: он берётся из живой раскладки в момент использования, поэтому карта не устаревает от переносов.
  const reuse = { map: new Map(), shaOfFile: new Map(), scanned: false }
  // Источником копии служит любой файл с проверенными байтами, который сотрудник не менял: и в разделе заявки, и в «9. Редакции»
  // (исчезнувший с портала), и в «Прежних связях с реестром» (отвязанная запись). Хеш источника всё равно пересчитывается при копировании.
  const usable = (rec) => (rec?.state === 'ok' || rec?.state === 'hash-mismatch') && rec.path && rec.sha256 && !rec.modifiedOnPc
  const addReuse = (sha, ref) => {
    if (!sha) return
    if (!reuse.map.has(sha)) reuse.map.set(sha, new Map())
    reuse.map.get(sha).set(`${ref.id}:${ref.fileId}`, ref)
    // Содержимое файла с данным ID не меняется (ТЗ, п. 1): у файла без sha256 в пакете хеш известен по другой заявке.
    reuse.shaOfFile.set(ref.fileId, sha)
  }

  // ── Единственный проход по буферу за процесс ──────────────────────────────────────────────────────────────────────
  // Из записей строятся: карта повторного использования, граф записей реестра (кто чей родитель, в каких заявках показана) и
  // перечень того, что шаг 0 сверяет с диском (watch: заявка -> файлы, незавершённая работа, ID файлов пакета). Дальше все
  // три поддерживаются по ходу: apply и шаг 0 сбрасывают запись watch у тех, кого меняют, а шаг 0 перечитывает её.
  const registry = createRegistryIndex()
  const watch = new Map()
  const contractFileIds = new Map()

  // Указатель на незавершённую работу (pending.js): пункты по заявкам хранятся в памяти и записываются в .sync/pending.json, когда
  // меняются — после apply заявки, после шага 0. text — то, что сейчас в файле (null — файла нет или его надо переписать).
  const pointer = { items: new Map(), text: null }
  const setPending = (id, items) => {
    if (items.some((item) => !item.periodic)) pointer.items.set(id, items)
    else pointer.items.delete(id)
  }
  async function flushPointer(now, { force = false } = {}) {
    const next = buildPointer([...pointer.items].map(([id, items]) => ({ kind: 'request', id, items })), now)
    const text = pointerText(next)
    if (text === pointer.text && !force) return false
    // Нечего указывать и файла ещё нет — не создаём пустой.
    if (pointer.text === null && !next.entities.length && !force) return false
    await writePointer(syncDir, next, { fsp })
    pointer.text = text
    return true
  }

  function entryOf(record) {
    const layout = normalizeLayout(record.layout)
    const req = record.package?.request ?? {}
    const files = []
    for (const [id, rec] of Object.entries(layout.files)) {
      if (!rec.path || rec.unlinked) continue
      const seen = rec.modifiedOnPc ? rec.pc : rec
      files.push({ id, path: rec.path, size: seen?.size ?? null, mtimeMs: seen?.mtimeMs ?? null })
    }
    const pairIds = pairFiles(record.package?.files).map((f) => f.id)
    const fileIds = new Set([...Object.keys(layout.files), ...(record.package?.files ?? []).map((f) => f.id), ...pairIds])
    return {
      id: record.id, hash: record.hash, acceptedAt: record.acceptedAt ?? null, missingSince: record.marks?.missingSince ?? null,
      folder: layout.folder, contractId: req.contractId ?? null, shown: Object.keys(layout.registry), request: { object: req.object ?? null, counterparty: req.counterparty ?? null, type: req.type, number: req.number },
      files, items: entityItems(layout), fileIds,
      // «.md» принятого пакета без записи в раскладке (пакет принят программой 1.0.0) или в «9. Редакции» (после возврата с 1.0.0):
      // для 1.1.0 заявка «не изменилась», поэтому пару докачивает шаг 0.
      pairMissing: pairIds.some((id) => !layout.files[id] || Boolean(layout.files[id].goneAt)),
    }
  }

  function noteRequest(record) {
    const layout = normalizeLayout(record.layout)
    registry.setRequestContract(record.id, record.package?.request?.contractId ?? null)
    registry.setShown(record.id, Object.keys(layout.registry))
    watch.set(record.id, entryOf(record))
    setPending(record.id, watch.get(record.id).items)
    for (const [fileId, rec] of Object.entries(layout.files)) if (usable(rec)) addReuse(rec.sha256, { id: record.id, fileId })
  }

  async function ensureScan(ctx) {
    if (reuse.scanned) return
    reuse.scanned = true
    for (const entity of ctx.buffer.listEntities('contract')) {
      const record = await ctx.buffer.readEntity('contract', entity.id)
      if (!record?.package?.contract) continue
      registry.setContract(record.package)
      contractFileIds.set(record.id, new Set((record.package.files ?? []).map((f) => f.id)))
    }
    for (const entity of ctx.buffer.listEntities('request')) {
      const record = await ctx.buffer.readEntity('request', entity.id)
      if (record) noteRequest(record)
    }
  }
  const scanReuse = ensureScan

  // Перечитать запись заявки в watch (после apply или правки раскладки). Возвращает запись или null.
  async function loadEntry(ctx, id) {
    const record = await ctx.buffer.readEntity('request', id)
    if (!record) {
      watch.delete(id)
      setPending(id, [])
      return null
    }
    noteRequest(record)
    return watch.get(id)
  }
  // Какие записи реестра должны быть показаны в разделе 5 заявки по графу и настройке registry.allDs (только известные программе).
  const wantedRecords = (entry) => (entry.contractId ? registry.shownFor(entry.contractId, config.registry?.allDs === true).filter((cid) => registry.contracts.has(cid)) : [])
  const knownFileIds = () => {
    const out = new Set()
    for (const entry of watch.values()) for (const id of entry.fileIds) out.add(id)
    for (const ids of contractFileIds.values()) for (const id of ids) out.add(id)
    return out
  }

  // Источник изменён или пропал — пометить в его записи (в живой раскладке этой заявки либо в принятой записи другой).
  async function patchSource(ref, current, ctx, mutate) {
    if (ref.id === current.id) {
      const rec = current.layout.files[ref.fileId]
      if (rec) mutate(rec)
      return
    }
    // Отталкиваемся от самой свежей раскладки (readLayout): у той заявки мог прерваться apply, и файлы, которые он успел
    // разложить (контрольная точка), после updateLayout иначе были бы потеряны.
    if (!(await ctx.buffer.readEntity('request', ref.id))) return
    const layout = normalizeLayout(await ctx.buffer.readLayout('request', ref.id))
    if (!layout.files[ref.fileId]) return
    mutate(layout.files[ref.fileId])
    await ctx.buffer.updateLayout('request', ref.id, layout, {})
    watch.delete(ref.id)
  }
  // Копия по SHA-256 из локального файла: источник пересчитывается при копировании; не совпал — не используется; занят
  // (открыт в Word) — сейчас непригоден, файл скачивается, источник остаётся в карте.
  async function tryReuse(file, current, ctx) {
    await ensureScan(ctx)
    const sha256 = file.sha256 ?? reuse.shaOfFile.get(file.id) ?? null
    const refs = sha256 ? reuse.map.get(sha256) : null
    if (!refs) return null
    for (const [key, ref] of [...refs]) {
      if (ref.id === current.id && ref.fileId === file.id) continue
      const rec = ref.id === current.id ? current.layout.files[ref.fileId] : (await ctx.buffer.readEntity('request', ref.id))?.layout?.files?.[ref.fileId]
      if (!usable(rec) || rec.sha256 !== sha256) {
        refs.delete(key)
        continue
      }
      const copy = await downloader.copyForReuse({ id: file.id, src: abs(rec.path), size: file.size, sha256, signal: ctx.signal })
      if (copy.ok) return { status: 'ok', part: copy.part, size: copy.size, sha256: copy.sha256, etag: copy.etag ?? null, downloads: 0, reused: true }
      if (copy.reason === 'busy') continue
      refs.delete(key)
      if (copy.reason === 'changed') {
        log.warn('reuse_source_changed', { fileId: ref.fileId, requestId: ref.id })
        await patchSource(ref, current, ctx, (r) => { r.modifiedOnPc = true })
      } else {
        await patchSource(ref, current, ctx, (r) => { r.path = null })
      }
    }
    return null
  }

  // ── Желаемые положения ────────────────────────────────────────────────────────────────────────────────────────────
  const dirFor = (f, layout) => f.dirRel ?? joinRel(layout.folder, ...SECTIONS[sectionOf(f)])

  // Элементы для planNames: файлы пакета в своих разделах и исчезнувшие (с байтами) в «9. Редакции».
  function planItems(files, layout, pinned) {
    const sorted = [...files].sort(byUpload)
    const inPackage = new Set(sorted.map((f) => f.id))
    const items = sorted.map((f) => {
      const rec = layout.files[f.id]
      return { id: f.id, dir: dirFor(f, layout), base: sanitizeName(f.name), current: rec?.path ?? null, placedBase: rec?.base ?? null, pinned: pinned.has(f.id) }
    })
    for (const [id, rec] of Object.entries(layout.files).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (inPackage.has(id) || !rec.goneAt || !rec.path || followsPdf(rec, layout)) continue
      items.push({ id, dir: joinRel(layout.folder, ...SECTIONS.revisions), base: revisionName(rec.name, rec.goneAt), current: rec.path, placedBase: rec.base ?? null, pinned: pinned.has(id) })
    }
    return items
  }
  const planFileMoves = (files, layout, pinned = new Set()) => planNames(planItems(files, layout, pinned), { rootLength })

  // ── Пары «PDF → .md» ──────────────────────────────────────────────────────────────────────────────────────────────
  // Где паре положено лежать: в папке своего PDF под его фактическим именем + «.md»; у PDF без байтов (ещё не скачан, 409, 410)
  // — рядом с местом, которое ему назначил план. Одна функция на план переносов, отметку «ожидает переноса» и скачивание.
  function pairSpot(pdfId, layout, plan) {
    const rel = layout.files[pdfId]?.path ?? plan.get(pdfId)?.rel
    return rel ? { dir: dirOfRel(rel), base: `${baseOfRel(rel)}.md` } : null
  }
  const spotOf = (f, layout, plan) => (f.pairOf && pairSpot(f.pairOf, layout, plan)) || { dir: dirFor(f, layout), base: sanitizeName(f.name) }

  // «.md», ушедший с портала тем же пакетом, что и его PDF: имя в «9. Редакции» берётся от PDF, иначе при одноимённых PDF
  // приписки разошлись бы и текст лёг рядом с чужим файлом. Заменённый или удалённый раньше — сам по себе.
  function followsPdf(rec, layout) {
    const pdf = rec.pairOf ? layout.files[rec.pairOf] : null
    return Boolean(rec.goneAt && pdf?.path && pdf.goneAt === rec.goneAt)
  }

  // Желаемые положения только пар (и ушедших вместе с PDF) по фактическим местам остальных файлов. Второй проход после plan.
  function planPairs(pairs, layout, plan, pinned) {
    const followers = Object.entries(layout.files).filter(([, rec]) => rec.path && followsPdf(rec, layout)).sort(([a], [b]) => (a < b ? -1 : 1))
    if (!pairs.length && !followers.length) return new Map()
    const moving = new Set([...pairs.map((f) => f.id), ...followers.map(([id]) => id)])
    const item = (id, spot, rec) => ({ id, ...spot, current: rec?.path ?? null, placedBase: rec?.base ?? null, pinned: pinned.has(id) })
    const held = Object.entries(layout.files).filter(([id, rec]) => rec.path && !moving.has(id))
      .map(([id, rec]) => ({ id, dir: dirOfRel(rec.path), base: rec.base ?? baseOfRel(rec.path), current: rec.path, placedBase: rec.base ?? null, pinned: true }))
    const items = [
      ...held,
      ...pairs.map((f) => item(f.id, spotOf(f, layout, plan), layout.files[f.id])),
      ...followers.map(([id, rec]) => item(id, pairSpot(rec.pairOf, layout, plan), rec)),
    ]
    return new Map([...planNames(items, { rootLength })].filter(([id]) => moving.has(id)))
  }

  // Файл, изменённый на ПК, остаётся под своим именем; «ожидает переноса» он, пока на портале у него другое имя или раздел
  // (у пары — пока она не рядом со своим PDF под его именем).
  const stands = (rec, f, layout, plan) => {
    const spot = spotOf(f, layout, plan)
    return foldKey(dirOfRel(rec.path)) === foldKey(spot.dir) && rec.base === spot.base
  }

  // Нашёлся ли пропавший файл на ожидаемом месте или под приписками ID (процесс умер между rename и контрольной точкой).
  // Кандидаты строятся как для нового файла: желаемое место и прежнее, имена — простое, с первыми 8 знаками ID и с полным ID.
  async function recoverMissing(rec, id, target, signal) {
    if (!rec.sha256) return null
    const rels = []
    for (const rel of [target?.rel, rec.path]) {
      if (!rel) continue
      for (const base of new Set([target?.base, rec.base, baseOfRel(rel)].filter(Boolean))) {
        for (const candidate of candidateRels(joinRel(dirOfRel(rel), base), id, base)) if (!rels.includes(candidate)) rels.push(candidate)
      }
    }
    const found = await findOnDisk(rels, { sha256: rec.sha256, size: rec.size }, signal)
    return found.same ? { rel: found.same, st: found.st } : null
  }

  // Свести положение файлов к желаемому (переименование на портале, уход в «9. Редакции», незавершённые переносы).
  // Изменённый на ПК файл не переименовывается и не переносится (кроме переезда папки, relocateTree); занятый остаётся с
  // отметкой pendingMove (его переносит шаг 0). Контрольная точка — после каждого переноса.
  async function convergeMoves({ files, layout, pinned, stats, persist, signal, plan = planFileMoves(files, layout, pinned) }) {
    const byId = new Map(files.map((f) => [f.id, f]))
    let changed = false
    for (const [id, rec] of Object.entries(layout.files)) {
      if (!rec.path) continue
      throwIfAborted(signal)
      const target = plan.get(id)
      if (!target || target.rel === rec.path) {
        if (target?.kept && rec.pendingMove && !rec.modifiedOnPc) delete rec.pendingMove
        continue
      }
      if (rec.modifiedOnPc) {
        // Файл уже известен как изменённый: проверка нужна, только чтобы заметить, что его удалили или вернули к оригиналу.
        const verdict = await inspectLocal(rec)
        if (verdict === 'missing') {
          log.warn('file_missing_locally', { fileId: id })
          rec.path = null
          delete rec.modifiedOnPc
          delete rec.pc
          delete rec.pendingMove
          changed = true
          continue
        }
        if (verdict !== 'ok') {
          pinned.add(id)
          continue
        }
        // Правку откатили: файл снова обычный, переносится как любой другой.
      }
      const verdict = await inspectLocal(rec)
      if (verdict === 'missing') {
        const found = await recoverMissing(rec, id, target, signal)
        if (found) {
          rec.path = found.rel
          rec.size = found.st.size
          rec.mtimeMs = found.st.mtimeMs
          log.info('file_found_at_target', { fileId: id })
        } else {
          log.warn('file_missing_locally', { fileId: id })
          rec.path = null
        }
        delete rec.pendingMove
        changed = true
        continue
      }
      if (verdict === 'modified') {
        pinned.add(id)
        changed = true
        continue
      }
      if (verdict === 'busy') {
        rec.pendingMove = true
        pinned.add(id)
        stats.pending++
        changed = true
        continue
      }
      const destination = await freeRel(target.rel, id, target.base, rec.path)
      rec.movingTo = destination
      await persist()
      const result = await moveFile(rec.path, destination)
      delete rec.movingTo
      if (result === 'busy') {
        rec.pendingMove = true
        pinned.add(id)
        stats.pending++
        changed = true
        await persist()
        continue
      }
      log.info('file_moved', { fileId: id })
      rec.path = destination
      rec.base = target.base
      const f = byId.get(id)
      if (f) rec.name = f.pairOf ? target.base : f.name
      delete rec.pendingMove
      stats.moved++
      changed = true
      await persist()
    }
    return changed
  }

  // ── Принятие байтов ───────────────────────────────────────────────────────────────────────────────────────────────
  // Запись для файла с байтами (общие поля).
  const fileFields = (f, planned, extra = {}) => ({
    name: f.pairOf ? planned.base : f.name, category: f.category, section: f.dirRel ? 'registry' : sectionOf(f), base: planned.base, declared: f.sha256 ?? null,
    ...(f.reg ? { reg: f.reg } : {}), ...(f.pairOf ? { pairOf: f.pairOf } : {}), ...extra,
  })

  // «Отпечаток не совпал» или «ок» по результату загрузки.
  function applyVerdict(rec, got, stats) {
    const mismatch = got.status === 'mismatch'
    rec.state = mismatch ? 'hash-mismatch' : 'ok'
    if (mismatch) {
      rec.mismatch = got.reason
      stats.mismatch++
    } else delete rec.mismatch
  }

  // ── apply заявки ──────────────────────────────────────────────────────────────────────────────────────────────────
  // Общая часть apply и шага 0. persist(layout) записывает промежуточную раскладку (checkpointLayout или updateLayout).
  // contractOverride — { id, pkg }: пакет записи реестра, который принимается сейчас и в буфере ещё прежний.
  // Возвращает { layout, marks, stats }.
  async function settleRequest({ id, pkg, layout, ctx, persist: persistLayout, prevAccepted, missingSince = null, contractOverride = null }) {
    const req = pkg.request
    const signal = ctx.signal
    const nowIso = ctx.now().toISOString()
    const reconciling = ctx.reason === 'reconcile'
    const stats = { downloaded: 0, reused: 0, gone: 0, moved: 0, pending: 0, mismatch: 0, changedInStorage: 0, missingInStorage: 0, notFound: 0, serverError: 0, adopted: 0, restored: 0 }
    // Раскладка записывается только если она изменилась с прошлой записи: шаг 0 не должен без нужды переписывать запись буфера.
    let lastSaved = JSON.stringify(layout)
    const persist = async () => {
      const text = JSON.stringify(layout)
      if (text === lastSaved) return
      lastSaved = text
      await persistLayout(JSON.parse(text))
    }
    const current = { id, layout }
    const getContract = async (contractId) => (contractOverride?.id === contractId ? contractOverride.pkg : ctx.getPackage('contract', contractId))
    await ensureScan(ctx)

    // 0. Прерванные операции прошлого запуска: файл уже перенесён или уже положен, а раскладка не успела записаться.
    await recoverJournals(layout, signal)

    // 1. Папка заявки. Смена объекта, контрагента, типа или имени папки объекта: прежняя папка запоминается, содержимое
    // переносится по файлам ниже, опустевшая папка удаляется. Различие только в регистре — та же папка в Windows.
    let folderRel = requestFolderSegments(req, config.objectFolders, warnOnce).join('/')
    if (layout.folder && foldKey(layout.folder) === foldKey(folderRel)) folderRel = layout.folder
    else if (layout.folder && !layout.oldFolders.includes(layout.folder)) layout.oldFolders.push(layout.folder)
    layout.oldFolders = layout.oldFolders.filter((old) => foldKey(old) !== foldKey(folderRel))
    layout.folder = folderRel

    // 2. Записи реестра в разделе 5 и файлы пакета: категории, возврат в пакет, исчезновение.
    const shown = await planRegistry({ id, req, layout, getContract })
    const files = [...(pkg.files ?? []), ...shown.files].sort(byUpload)
    // «.md» к PDF заявки — тоже файлы пакета, но их место зависит от того, где встал PDF: везде ниже они идут вторым проходом.
    const pairs = pairFiles(pkg.files).sort(byUpload)
    const all = [...files, ...pairs]
    const inPackage = new Set(all.map((f) => f.id))
    for (const f of all) {
      const rec = layout.files[f.id]
      if (!rec) continue
      rec.category = f.category
      rec.section = f.dirRel ? 'registry' : sectionOf(f)
      if (rec.goneAt) rec.goneAt = null
      // Заявленный отпечаток исправили на сервере, и он теперь равен нашим байтам: файл верный.
      if (rec.state === 'hash-mismatch' && f.sha256 && f.sha256 === rec.sha256) {
        rec.state = 'ok'
        rec.declared = f.sha256
        delete rec.mismatch
      } else if (rec.state === 'ok' && f.sha256 && f.sha256 === rec.sha256) rec.declared = f.sha256
    }
    for (const [fileId, rec] of Object.entries(layout.files)) {
      if (inPackage.has(fileId) || rec.goneAt || rec.unlinked) continue
      rec.goneAt = nowIso
      stats.gone++
      log.info('file_gone_from_portal', { fileId })
    }

    // 3. Переезд папок по файлам: прежние папки заявки и папки внутри неё (запись реестра сменила имя или отвязана).
    await ensureSkeleton(folderRel)
    for (const old of [...layout.oldFolders]) {
      const result = await relocateTree(old, folderRel, { layout, persist, isOwned: ownedInFolder, signal })
      if (result.moved) stats.moved += result.moved
      stats.pending += result.busy
      if (await pruneFolder(old)) layout.oldFolders = layout.oldFolders.filter((x) => x !== old)
    }
    for (const tree of [...layout.pendingTrees]) {
      // Запись, сменившая имя внутри раздела 5, переезжает со своим описанием (оно перезапишется). В «Прежние связи с реестром»
      // описание — архивный снимок: оно не принадлежит программе и при занятом имени получает приписку « (до <дата>)».
      const archive = foldKey(tree.to).startsWith(`${foldKey(joinRel(layout.folder, REGISTRY_DIR))}/`)
      const result = await relocateTree(tree.from, tree.to, {
        layout, persist, signal,
        isOwned: archive ? (inside) => foldKey(inside) === foldKey(REGISTRY_RECORD_FILE) : () => false,
        conflictTag: `до ${formatDate(nowIso)}`,
      })
      stats.pending += result.busy
      if (await pruneFolder(tree.from)) layout.pendingTrees = layout.pendingTrees.filter((x) => x !== tree)
    }
    // Записи файлов отвязанных записей остаются (unlinked): они ведут путь в «Прежних связях с реестром», и такой файл служит
    // источником копии по SHA-256; при повторной связи записи он возвращается на место без скачивания.

    // 4. Что на диске: правка сотрудника (размер и время изменения, при расхождении — SHA-256) или удалённый файл. Пропавший
    // файл сначала ищется там, где ему быть (процесс мог умереть между rename и записью раскладки), иначе будет восстановлен.
    const pinned = new Set()
    const plan0 = planFileMoves(files, layout, pinned)
    for (const [fileId, target] of planPairs(pairs, layout, plan0, pinned)) plan0.set(fileId, target)
    for (const [fileId, rec] of Object.entries(layout.files)) {
      if (!rec.path) continue
      throwIfAborted(signal)
      const verdict = await inspectLocal(rec)
      if (verdict === 'missing' && rec.unlinked) {
        // Файл из архива связей пропал: восстанавливать нечего (записи в разделе 5 больше нет).
        delete layout.files[fileId]
      } else if (verdict === 'missing') {
        const found = await recoverMissing(rec, fileId, plan0.get(fileId), signal)
        if (found) {
          rec.path = found.rel
          rec.size = found.st.size
          rec.mtimeMs = found.st.mtimeMs
          log.info('file_found_at_target', { fileId })
        } else {
          log.warn('file_deleted_locally', { fileId })
          rec.path = null
          delete rec.modifiedOnPc
          delete rec.pc
          delete rec.originalAt
          delete rec.originalPath
          delete rec.pendingMove
          if (!rec.goneAt && rec.state === 'ok') stats.restored++
        }
      }
    }
    await persist()

    // 5. Что лежит на месте, а что нужно перенести: уход в «9. Редакции», переименование.
    for (const [fileId, rec] of Object.entries(layout.files)) if (rec.modifiedOnPc) pinned.add(fileId)
    if (await convergeMoves({ files, layout, pinned, stats, persist, signal })) await persist()

    // 6. Файлы, которые нужно получить: новые, без байтов (если пора), повторы, замены.
    const byId = new Map(all.map((f) => [f.id, f]))
    const plan = planFileMoves(files, layout, pinned)

    const failure = (f, rec, state, info = {}) => {
      const wait = GONE_RETRY_MS[state]
      const nextTryAt = new Date(ctx.now().getTime() + wait).toISOString()
      if (rec?.path) {
        // Байты уже есть (новая загрузка не удалась): состояние файла не меняем, повтор — позже.
        rec.nextTryAt = nextTryAt
      } else {
        layout.files[f.id] = {
          name: f.name, category: f.category, section: f.dirRel ? 'registry' : sectionOf(f), ...(f.reg ? { reg: f.reg } : {}), ...(f.pairOf ? { pairOf: f.pairOf } : {}), base: null, path: null,
          size: f.size ?? null, mtimeMs: null, sha256: null, declared: f.sha256 ?? null, etag: null, state, goneAt: null, nextTryAt,
        }
      }
      log.warn('file_not_received', { fileId: f.id, state, http: info.http ?? null, code: info.code ?? null })
    }

    // Новые байты есть (.part или копия): положить на место, ничего не перезаписывая.
    const settleBytes = async (f, rec, got) => {
      const spot = spotOf(f, layout, plan)
      const planned = plan.get(f.id) ?? { rel: joinRel(spot.dir, spot.base), base: spot.base }
      const candidates = candidateRels(planned.rel, f.id, planned.base)
      if (rec?.path) return replaceBytes(f, rec, got, planned)
      // Файл мог уже лежать на месте (буфер восстановлен, или процесс умер после rename): тот же SHA-256 — не плодим дубль.
      const found = await findOnDisk(candidates, { sha256: got.sha256, size: got.size }, signal)
      if (found.same) {
        layout.files[f.id] = adoptedRecord(f, planned, found, got)
        applyVerdict(layout.files[f.id], got, stats)
        stats.adopted++
        log.info('file_adopted', { fileId: f.id })
        await downloader.discard(f.id)
        await persist()
        return null
      }
      return placeNew(f, rec, got, planned)
    }

    const adoptedRecord = (f, planned, found, got) => ({
      ...fileFields(f, planned), path: found.same, size: found.st.size, mtimeMs: found.st.mtimeMs, sha256: got.sha256, etag: got.etag ?? null,
      goneAt: null, nextTryAt: null, state: 'ok',
    })

    async function placeNew(f, rec, got, planned) {
      const destination = await freeRel(planned.rel, f.id, planned.base)
      // Намерение пишется до rename: если процесс умрёт между rename и контрольной точкой, файл будет принят без повторной загрузки.
      layout.files[f.id] = {
        ...fileFields(f, planned), path: null, size: got.size, mtimeMs: null, sha256: got.sha256, etag: got.etag ?? null, goneAt: null, nextTryAt: null,
        state: got.status === 'mismatch' ? 'hash-mismatch' : 'ok', placingTo: destination, placingSha: got.sha256, placingSize: got.size,
      }
      await persist()
      try {
        await downloader.placePart(f.id, abs(destination))
      } catch (err) {
        if (!BUSY.has(err?.code)) throw err
        log.warn('file_place_busy', { fileId: f.id })
        delete layout.files[f.id].placingTo
        stats.pending++
        layout.files[f.id].pendingMove = true
        await persist()
        return null
      }
      // Сначала метка, потом stat: запись потока на NTFS меняет время изменения файла, а в раскладке нужно итоговое.
      const marked = await markWeb(destination)
      const st = await fsp.stat(abs(destination))
      const next = layout.files[f.id]
      Object.assign(next, { path: destination, size: st.size, mtimeMs: st.mtimeMs })
      if (!marked) flagMotw(next, 'path', nowIso)
      delete next.placingTo
      delete next.placingSha
      delete next.placingSize
      delete next.pendingMove
      applyVerdict(next, got, stats)
      if (got.reused) stats.reused++
      else stats.downloaded++
      if (got.status !== 'mismatch') addReuse(got.sha256, { id, fileId: f.id })
      await persist()
      return destination
    }

    // Замена байтов у файла, который уже лежит в папке (смена sha256 в пакете или ETag объекта; позже появился заявленный хеш).
    // Поверх файла не пишем никогда (решение по судейству 6а, К1).
    async function replaceBytes(f, rec, got, planned) {
      if (got.sha256 === rec.sha256) {
        // Файл изменён на ПК, а оригинала рядом ещё нет: полученные байты — и есть оригинал, второй раз их не качаем.
        if (rec.modifiedOnPc && !rec.originalAt && rec.path) return placeOriginalBeside(f, rec, got)
        // Те же байты: меняются только сведения (ETag, заявленный отпечаток, состояние); файл на диске не трогаем.
        rec.etag = got.etag ?? rec.etag
        rec.declared = f.sha256 ?? null
        rec.nextTryAt = null
        delete rec.replacePending
        applyVerdict(rec, got, stats)
        await downloader.discard(f.id)
        await persist()
        return null
      }
      const verdict = await inspectLocal(rec)
      if (verdict === 'busy') {
        // Файл открыт: готовый .part остаётся (с фактическим SHA-256 в .part.json) и берётся без повторной загрузки.
        log.warn('file_replace_busy', { fileId: f.id })
        rec.pendingMove = true
        rec.replacePending = true
        stats.pending++
        await persist()
        return null
      }
      if (verdict === 'modified') return placeOriginalBeside(f, rec, got)
      if (verdict === 'ok') {
        // Прежние байты — в «9. Редакции» как «<имя> (до <дата>)»; новые — на своё место (через freeRel).
        const archive = await freeRel(joinRel(layout.folder, ...SECTIONS.revisions, revisionName(rec.name, nowIso)), f.id, revisionName(rec.name, nowIso))
        const moved = await moveFile(rec.path, archive)
        if (moved === 'busy') {
          log.warn('file_replace_busy', { fileId: f.id })
          rec.pendingMove = true
          rec.replacePending = true
          stats.pending++
          await persist()
          return null
        }
        log.info('file_archived_before_replace', { fileId: f.id })
      }
      // 'missing' — прежних байтов уже нет: просто новый файл.
      layout.files[f.id] = { ...fileFields(f, planned), path: null, size: null, mtimeMs: null, sha256: null, etag: null, goneAt: null, nextTryAt: null, state: 'ok' }
      return placeNew(f, null, got, planned)
    }

    // Правка сотрудника цела; байты с портала — рядом, как оригинал « (с портала <дата>)».
    async function placeOriginalBeside(f, rec, got) {
      const put = await putOriginal({ id: f.id, rec, got, nowIso, persist })
      if (!put) {
        rec.pendingMove = true
        rec.replacePending = true
        await persist()
        return null
      }
      Object.assign(rec, { size: put.st.size, mtimeMs: put.st.mtimeMs, sha256: got.sha256, etag: got.etag ?? null, declared: f.sha256 ?? null, originalAt: nowIso, originalPath: put.destination })
      if (!put.marked) flagMotw(rec, 'originalPath', nowIso)
      delete rec.nextTryAt
      delete rec.replacePending
      applyVerdict(rec, got, stats)
      if (got.reused) stats.reused++
      else stats.downloaded++
      log.info('original_placed_beside', { fileId: f.id })
      await persist()
      return put.destination
    }

    const worker = async (job) => {
      throwIfAborted(signal)
      const { file: f } = job
      const rec = layout.files[f.id]
      try {
        if (job.check) {
          // Конечное состояние «отпечаток не совпал»: новая загрузка — только при смене ETag объекта. Спрашивает только HEAD.
          const etag = await downloader.headEtag(f.id, { signal })
          if (rec) rec.etagCheckAt = nowIso
          if (!etag || etag === rec?.etag) return
        }
        // Файл с известным SHA-256 мог остаться на месте (потерян буфер): тот же хеш — принимаем, не скачивая.
        if (!rec?.path && f.sha256 && !rec?.placingTo) {
          const planned = plan.get(f.id)
          const found = planned ? await findOnDisk(candidateRels(planned.rel, f.id, planned.base), { sha256: f.sha256, size: f.size }, signal) : null
          if (found?.same) {
            layout.files[f.id] = adoptedRecord(f, planned, found, { sha256: f.sha256, etag: null })
            stats.adopted++
            log.info('file_adopted', { fileId: f.id })
            await persist()
            return
          }
          if (found?.plainDiffers && !prevAccepted && !rec) {
            // Буфера нет, а на ожидаемом месте лежит файл с тем же именем и другим содержимым: так выглядит правка сотрудника
            // (ТЗ, п. 5.5). Файл не трогаем; оригинал с портала положим рядом (placeOriginals).
            layout.files[f.id] = adoptModified(f, planned, await fsp.stat(abs(planned.rel)))
            stats.adopted++
            log.info('file_adopted_modified', { fileId: f.id })
            await persist()
            return
          }
        }
        let got = f.sha256 || reuse.shaOfFile.has(f.id) ? await tryReuse(f, current, ctx) : null
        got ??= await downloader.fetchFile({ id: f.id, size: f.size, sha256: f.sha256 ?? null, signal, priorAttempts: job.priorAttempts })
        if (got.status === 'ok' || got.status === 'mismatch') {
          await settleBytes(f, rec, got)
          return
        }
        if (got.status === 'changed') stats.changedInStorage++
        else if (got.status === 'missing') stats.missingInStorage++
        else stats.notFound++
        failure(f, rec, got.status === 'changed' ? 'changed-in-storage' : got.status === 'missing' ? 'missing-in-storage' : 'not-found', got)
        await persist()
      } catch (err) {
        if (!isFileFailure(err)) throw err
        stats.serverError++
        log.warn('file_server_error', { fileId: f.id, kind: err.kind, http: err.status ?? null })
        failure(f, rec, 'server-error', { http: err.status ?? null, code: err.code ?? null })
        await persist()
      }
    }
    const adoptModified = (f, planned, st) => ({
      ...fileFields(f, planned), path: planned.rel, size: f.size ?? null, mtimeMs: null, sha256: f.sha256, etag: null, goneAt: null, nextTryAt: null,
      state: 'ok', modifiedOnPc: true, pc: { size: st.size, mtimeMs: st.mtimeMs },
    })
    const fetchAll = async (list) => {
      const jobs = []
      for (const f of list) {
        const job = await jobFor(f, layout.files[f.id], { nowIso, reconciling })
        if (job) jobs.push(job)
      }
      await runPool(jobs, config.downloads ?? 4, worker)
    }
    try {
      await fetchAll(files)
      // Обычные файлы встали на места — теперь пары: лежащие переезжают к своим PDF, затем скачиваются недостающие.
      const pairPlan = planPairs(pairs, layout, plan, pinned)
      for (const [fileId, target] of pairPlan) plan.set(fileId, target)
      if (await convergeMoves({ files: pairs, layout, pinned, stats, persist, signal, plan: pairPlan })) await persist()
      await fetchAll(pairs)
    } finally {
      // Что успели — зафиксировано после каждого файла; здесь только страховка.
      await persist().catch(() => {})
    }

    // 6. Оригиналы рядом с файлами, изменёнными на ПК (ТЗ, п. 5.5).
    await placeOriginals({ files: byId, layout, nowIso, ctx, current, persist, stats })
    await retryMotw({ layout, nowIso, persist })

    // 7. Отметки «ожидает переноса»: изменённый на ПК файл — пока стоит не там, где его теперь хочет портал. С какого времени у
    // записи файла и у заявки есть незавершённая работа (указатель .sync/pending.json, pending.js).
    for (const [fileId, rec] of Object.entries(layout.files)) {
      if (!rec.path) continue
      const f = byId.get(fileId)
      if (rec.modifiedOnPc && f) {
        if (stands(rec, f, layout, plan)) delete rec.pendingMove
        else rec.pendingMove = true
      }
    }
    for (const rec of Object.values(layout.files)) {
      if (fileReasons(rec).some((r) => !r.periodic)) rec.pendingSince ??= nowIso
      else delete rec.pendingSince
    }

    // 8. Карточка, переписка, история, описания записей реестра.
    const contract = req.contractId ? await getContract(req.contractId) : null
    const written = await writeOwnedFiles({ pkg, layout, contract, related: shown.packages, shown: shown.wanted, requestId: id, missingSince })
    layout.ownedPending = written.busy ? true : undefined
    if (!layout.ownedPending) delete layout.ownedPending
    if (layoutReasons(layout).length) layout.pendingSince ??= nowIso
    else delete layout.pendingSince
    for (const [fileId, rec] of Object.entries(layout.files)) if (rec.goneAt && !rec.placingTo) await downloader.discard(fileId)

    await persist()
    const refetchPackage = Object.values(layout.files).some((rec) => rec.state === 'not-found' && !rec.goneAt)
    log.info('request_applied', { number: req.number, reason: ctx.reason, files: files.length, ...stats })
    return { layout, marks: { refetchPackage }, stats }
  }

  // Что делать с файлом пакета: null — ничего, иначе описание задания на получение байтов.
  async function jobFor(f, rec, { nowIso, reconciling }) {
    if (!rec) return { file: f, reset: false, priorAttempts: 0, why: 'new' }
    if (rec.nextTryAt && rec.nextTryAt > nowIso) return null
    // Замена отложена (файл был занят), готовый .part лежит в .sync: берётся без повторной загрузки, как только файл освободился.
    if (rec.replacePending && rec.path) return { file: f, reset: true, priorAttempts: 0, why: 'replace-pending' }
    // Файл с конечным «отпечаток не совпал», удалённый сотрудником: нужны байты, а не новая проверка — одна загрузка, без повторной.
    if (!rec.path) return { file: f, reset: false, priorAttempts: rec.state === 'hash-mismatch' ? 1 : 0, why: rec.state === 'ok' || rec.state === 'hash-mismatch' ? 'restore' : 'retry' }
    if (rec.state === 'hash-mismatch') {
      if ((f.sha256 ?? null) !== (rec.declared ?? null)) return { file: f, reset: true, priorAttempts: 0, why: 'declared-changed' }
      const due = !reconciling || !rec.etagCheckAt || Date.parse(nowIso) - Date.parse(rec.etagCheckAt) >= ETAG_CHECK_MS
      if (rec.etag && due) return { file: f, reset: true, priorAttempts: 0, why: 'etag-check', check: true }
      return null
    }
    // Позже портал посчитал SHA-256 и он не совпал с байтами: ОДНА повторная загрузка (ТЗ, п. 5.4), затем конечное состояние.
    if (rec.state === 'ok' && f.sha256 && f.sha256 !== rec.sha256 && rec.declared !== f.sha256) return { file: f, reset: true, priorAttempts: 1, why: 'late-hash' }
    return null
  }

  // Прерванные операции: перенос (movingTo) и размещение .part (placingTo) успели выполниться, а раскладка — нет.
  async function recoverJournals(layout, signal) {
    for (const [id, rec] of Object.entries(layout.files)) {
      if (rec.movingTo) {
        const to = rec.movingTo
        delete rec.movingTo
        const stillThere = rec.path ? await exists(rec.path) : false
        if (!stillThere && (await exists(to))) {
          rec.path = to
          log.info('move_recovered', { fileId: id })
        }
      }
      if (rec.placingTo) {
        const to = rec.placingTo
        const sha = rec.placingSha
        const size = rec.placingSize
        delete rec.placingTo
        delete rec.placingSha
        delete rec.placingSize
        if (!rec.path) {
          const found = await findOnDisk([to], { sha256: sha, size }, signal)
          if (found.same) {
            Object.assign(rec, { path: to, size: found.st.size, mtimeMs: found.st.mtimeMs })
            await downloader.discard(id)
            log.info('place_recovered', { fileId: id })
          }
        }
      }
      if (rec.originalPlacingTo) {
        // Оригинал рядом с правкой успел лечь на место, а запись — нет: принимаем его (новые байты становятся «с портала»).
        const to = rec.originalPlacingTo
        const sha = rec.originalPlacingSha
        const size = rec.originalPlacingSize
        delete rec.originalPlacingTo
        delete rec.originalPlacingSha
        delete rec.originalPlacingSize
        const found = rec.path ? await findOnDisk([to], { sha256: sha, size }, signal) : { same: null }
        if (found.same) {
          Object.assign(rec, { originalPath: to, originalAt: rec.originalAt ?? new Date(found.st.mtimeMs).toISOString(), sha256: sha, size: found.st.size })
          await downloader.discard(id)
          log.info('original_recovered', { fileId: id })
        }
      }
    }
  }

  // Положить проверенные байты рядом с изменённым на ПК файлом как оригинал. Намерение (originalPlacingTo) пишется до rename:
  // после обрыва лежащий файл опознаётся без второй загрузки. null — файл-назначение занят (повторит шаг 0).
  async function putOriginal({ id, rec, got, nowIso, persist }) {
    const stem = withSuffix(baseOfRel(rec.path), ` (с портала ${formatDate(nowIso)})`)
    const destination = await freeNamed(dirOfRel(rec.path), stem, `ID ${String(id).slice(0, 8)}`)
    Object.assign(rec, { originalPlacingTo: destination, originalPlacingSha: got.sha256, originalPlacingSize: got.size })
    await persist()
    const clear = () => { delete rec.originalPlacingTo; delete rec.originalPlacingSha; delete rec.originalPlacingSize }
    try {
      await downloader.placePart(id, abs(destination))
    } catch (err) {
      clear()
      if (!BUSY.has(err?.code)) throw err
      return null
    }
    const marked = await markWeb(destination)
    const st = await fsp.stat(abs(destination))
    clear()
    return { destination, st, marked }
  }

  // Метка «из интернета», которую не удалось записать (motw: false), повторяется раз в сутки. Файл сотрудника не помечается.
  async function retryMotw({ layout, nowIso, persist }) {
    let changed = false
    for (const rec of Object.values(layout.files)) {
      if (rec.motw !== false || (rec.motwTryAt && rec.motwTryAt > nowIso)) continue
      const left = []
      for (const field of rec.motwTargets ?? []) {
        const rel = rec[field]
        if (!rel || (field === 'path' && rec.modifiedOnPc)) continue
        if (!(await markWeb(rel))) left.push(field)
        else if (field === 'path') {
          // Запись потока может менять время изменения файла: в раскладке остаётся итоговое.
          const st = await statOrNull(rel)
          if (st) Object.assign(rec, { size: st.size, mtimeMs: st.mtimeMs })
        }
      }
      if (left.length) {
        rec.motwTargets = left
        rec.motwTryAt = new Date(Date.parse(nowIso) + MOTW_RETRY_MS).toISOString()
      } else {
        delete rec.motw
        delete rec.motwTargets
        delete rec.motwTryAt
      }
      changed = true
    }
    if (changed) await persist()
  }

  // Оригинал, положенный раньше (буфер потерян или запись не успела записаться): « (с портала <дата>)» с приписками
  // « (ID …)» и «(n)» рядом с файлом, с теми же размером и SHA-256, что и у байтов с портала.
  async function findOriginalBeside(rec, signal) {
    const dir = dirOfRel(rec.path)
    const { stem, ext } = splitExt(baseOfRel(rec.path))
    let names
    try {
      names = await fsp.readdir(abs(dir))
    } catch (err) {
      if (err?.code === 'ENOENT') return null
      throw err
    }
    const re = new RegExp(`^(.*?) \\(с портала \\d{2}\\.\\d{2}\\.\\d{4}\\)(?: \\(ID [^)]*\\))?(?: \\(\\d+\\))?${escapeRe(ext)}$`, 'i')
    const rels = names.sort().filter((name) => {
      const match = re.exec(name)
      return match && stem.startsWith(match[1]) && foldKey(joinRel(dir, name)) !== foldKey(rec.path)
    }).map((name) => joinRel(dir, name))
    if (!rels.length) return null
    const found = await findOnDisk(rels, { sha256: rec.sha256, size: rec.size }, signal)
    return found.same
  }

  // Оригинал с портала рядом с изменённым на ПК файлом: сначала ищется уже лежащий рядом (по SHA-256), затем источник — другая
  // копия по SHA-256 (проверенная при копировании) или скачивание. Оригинал кладётся один раз; удалённый сотрудником не
  // восстанавливается.
  async function placeOriginals({ files, layout, nowIso, ctx, current, persist, stats }) {
    for (const [fileId, rec] of Object.entries(layout.files)) {
      if (!rec.modifiedOnPc || !rec.path || rec.originalAt || !rec.sha256 || rec.unlinked) continue
      if (rec.originalNextTryAt && rec.originalNextTryAt > nowIso) continue
      const beside = await findOriginalBeside(rec, ctx.signal)
      if (beside) {
        Object.assign(rec, { originalAt: nowIso, originalPath: beside })
        delete rec.originalNextTryAt
        log.info('original_found_beside', { fileId })
        await persist()
        continue
      }
      const f = files.get(fileId)
      const spec = { id: fileId, size: rec.size ?? f?.size, sha256: rec.sha256 }
      let got = await tryReuse({ ...spec }, current, ctx)
      if (!got && f) {
        try {
          got = await downloader.fetchFile({ ...spec, signal: ctx.signal })
        } catch (err) {
          if (!isFileFailure(err)) throw err
          rec.originalNextTryAt = new Date(ctx.now().getTime() + GONE_RETRY_MS['server-error']).toISOString()
          continue
        }
      }
      if (!got || got.status !== 'ok') {
        const state = got?.status === 'changed' ? 'changed-in-storage' : got?.status === 'missing' ? 'missing-in-storage' : 'not-found'
        rec.originalNextTryAt = new Date(ctx.now().getTime() + GONE_RETRY_MS[state]).toISOString()
        if (got) log.warn('original_not_received', { fileId, http: got.http ?? null })
        continue
      }
      const put = await putOriginal({ id: fileId, rec, got, nowIso, persist })
      if (!put) continue
      Object.assign(rec, { originalAt: nowIso, originalPath: put.destination })
      if (!put.marked) flagMotw(rec, 'originalPath', nowIso)
      delete rec.originalNextTryAt
      if (got.reused) stats.reused++
      else stats.downloaded++
      log.info('original_placed_beside', { fileId })
      await persist()
    }
  }

  // Принадлежит ли программе файл по относительному пути внутри переносимой папки заявки (перезаписывается всегда, ТЗ, п. 5.5):
  // карточка, переписка, история и описание записи именно в разделе 5 (описание в «9. Редакции\Прежние связи» — архив, не своё).
  function ownedInFolder(inside) {
    const key = foldKey(inside)
    return key === foldKey(CARD_FILE) || key === foldKey(joinRel(DISCUSSION_DIR, CORRESPONDENCE_FILE)) || key === foldKey(joinRel(HISTORY_DIR, HISTORY_FILE))
      || REGISTRY_RECORD_RE.test(key)
  }

  // Файлы программы: карточка, переписка, история и описания записей реестра. Записываются только при изменении содержимого
  // (render.js). busy — какой-то из файлов занят (открыт в редакторе): шаг 0 допишет.
  async function writeOwnedFiles({ pkg, layout, contract = null, related = [], shown = [], requestId = null, missingSince = null }) {
    const folderRel = layout.folder
    const tempDir = syncDir
    const results = [
      await writeIfChanged({ file: abs(joinRel(folderRel, CARD_FILE)), text: renderCard({ pkg, layout, contract, related, missingSince }), tempDir, fsp, pause }),
      await writeIfChanged({ file: abs(joinRel(folderRel, DISCUSSION_DIR, CORRESPONDENCE_FILE)), text: renderCorrespondence({ pkg, layout }), tempDir, fsp, pause }),
      await writeIfChanged({ file: abs(joinRel(folderRel, HISTORY_DIR, HISTORY_FILE)), text: renderHistory({ pkg }), tempDir, fsp, pause }),
    ]
    for (const w of shown) {
      const dirRel = joinRel(folderRel, REGISTRY_DIR, w.name)
      const text = renderRegistryRecord({ pkg: w.pkg, layout, folder: dirRel, requestFolder: folderRel, requestId, displayIdOf: (cid) => registry.contracts.get(cid)?.displayId ?? null })
      results.push(await writeIfChanged({ file: abs(joinRel(dirRel, REGISTRY_RECORD_FILE)), text, tempDir, fsp, pause }))
    }
    const busy = results.includes('busy')
    if (busy) log.warn('owned_files_busy', { folder: 'заявка' })
    return { written: results.filter((r) => r === true).length, busy }
  }

  // Записи реестра, которые показываются в разделе 5 этой заявки (registry.js): собственная и цепочка до основного договора, при
  // registry.allDs — вся семья. Возвращает файлы этих записей (как файлы пакета, с папкой записи и признаком reg), пакеты и имена
  // папок. Заодно: запись, переименованная или отвязанная, ставится в очередь на перенос по файлам (layout.pendingTrees).
  async function planRegistry({ id, req, layout, getContract }) {
    const wanted = []
    const unavailable = new Set()
    const ids = req.contractId ? registry.shownFor(req.contractId, config.registry?.allDs === true) : []
    for (const cid of ids) {
      const rpkg = await getContract(cid)
      if (!rpkg?.contract) unavailable.add(cid)
      else wanted.push({ id: cid, pkg: rpkg, name: registryRecordFolderName(rpkg.contract) })
    }
    const base = joinRel(layout.folder, REGISTRY_DIR)
    const addTree = (from, to) => {
      if (foldKey(from) === foldKey(to)) return
      if (!layout.pendingTrees.some((t) => foldKey(t.from) === foldKey(from) && foldKey(t.to) === foldKey(to))) layout.pendingTrees.push({ from, to })
    }
    const shownNow = new Set(wanted.map((w) => w.id))
    for (const [cid, entry] of Object.entries(layout.registry)) {
      // Пакет записи сейчас недоступен — это не отвязка: ничего не трогаем.
      if (shownNow.has(cid) || unavailable.has(cid)) continue
      addTree(joinRel(base, entry.name), joinRel(layout.folder, ...SECTIONS.revisions, OLD_LINKS_DIR, entry.name))
      for (const rec of Object.values(layout.files)) if (rec.reg === cid) rec.unlinked = true
      delete layout.registry[cid]
      log.info('registry_unlinked', { contractId: cid })
    }
    const files = []
    for (const w of wanted) {
      const entry = layout.registry[w.id]
      const dirRel = joinRel(base, w.name)
      // Запись снова связана с заявкой: отложенный перенос прежней папки отменяется.
      layout.pendingTrees = layout.pendingTrees.filter((t) => foldKey(t.from) !== foldKey(dirRel))
      if (entry && entry.name !== w.name) addTree(joinRel(base, entry.name), dirRel)
      layout.registry[w.id] = { name: w.name }
      for (const rec of Object.values(layout.files)) if (rec.reg === w.id && rec.unlinked) delete rec.unlinked
      for (const f of w.pkg.files ?? []) files.push({ ...f, dirRel, reg: w.id })
    }
    registry.setShown(id, Object.keys(layout.registry))
    return { files, wanted, packages: wanted.map((w) => w.pkg) }
  }

  async function applyRequest({ id, prev, next, ctx }) {
    registry.setRequestContract(id, next.package.request.contractId ?? null)
    const layout = normalizeLayout(ctx.layout)
    try {
      const out = await settleRequest({
        id, pkg: next.package, layout, ctx, prevAccepted: prev !== null && prev !== undefined,
        persist: (snapshot) => ctx.checkpointLayout(snapshot),
        missingSince: ctx.reason === 'missing' ? ctx.missingSince : null,
      })
      setPending(id, entityItems(out.layout))
      await flushPointer(ctx.now())
      return { layout: out.layout, marks: out.marks }
    } finally {
      // Запись принимается ядром после apply: watch перечитает её на шаге 0 следующего цикла.
      watch.delete(id)
    }
  }

  // Применить принятый пакет заявки заново к диску и записать итог в буфер (updateLayout): общий путь шага 0 и обновления раздела
  // «5. Основания и согласования» при изменении записи реестра. У заявки с контрольной точкой (прерванный apply нового пакета)
  // ничего не делаем: её apply завершится при принятии пакета и сам построит раздел.
  async function refreshRequest(ctx, requestId, { contractOverride = null, checkpoints = null } = {}) {
    const record = await ctx.buffer.readEntity('request', requestId)
    if (!record) return false
    const points = checkpoints ?? new Set((await ctx.buffer.listCheckpoints()).map((p) => `${p.kind}:${p.id}`))
    if (points.has(`request:${requestId}`)) return false
    const layout = normalizeLayout(record.layout)
    if (!layout.folder) return false
    const prevRefetch = record.marks?.refetchPackage === true
    try {
      const out = await settleRequest({
        id: requestId, pkg: record.package, layout, ctx, prevAccepted: true,
        persist: (snapshot) => ctx.buffer.updateLayout('request', requestId, snapshot, {}),
        missingSince: record.marks?.missingSince ?? null, contractOverride,
      })
      // Раскладку settleRequest уже записал (updateLayout по мере работы); здесь — только отметка «перечитать пакет», если сменилась.
      if (out.marks.refetchPackage !== prevRefetch) await ctx.buffer.updateLayout('request', requestId, out.layout, out.marks)
      setPending(requestId, entityItems(out.layout))
      await flushPointer(ctx.now())
      return true
    } finally {
      watch.delete(requestId)
    }
  }

  // Запись реестра изменилась: раздел «5. Основания и согласования» обновляется во ВСЕХ заявках, где она показана (собственная
  // запись заявки, цепочка до основного договора, при registry.allDs — вся семья), и карточка заявки, из которой запись создана,
  // — в том же цикле. Файл записи скачивается один раз по SHA-256 и копируется в остальные папки (общая карта повторного
  // использования). Пакет записи ядро примет после этого apply, поэтому он передаётся как есть (contractOverride).
  async function applyContract({ id, prev, next, ctx }) {
    // Пакет не менялся (запись исчезла из индекса или вернулась): раздел 5 обновлять нечего.
    if (ctx.reason === 'missing' || ctx.reason === 'restored') return
    await ensureScan(ctx)
    const allDs = config.registry?.allDs === true
    const before = prev ? registry.affectedRequests(id, allDs) : new Set()
    registry.setContract(next.package)
    contractFileIds.set(id, new Set((next.package.files ?? []).map((f) => f.id)))
    const targets = [...new Set([...before, ...registry.affectedRequests(id, allDs)])].sort()
    if (!targets.length) return
    const checkpoints = new Set((await ctx.buffer.listCheckpoints()).map((p) => `${p.kind}:${p.id}`))
    const sub = { ...ctx, reason: 'refresh' }
    for (const requestId of targets) {
      throwIfAborted(ctx.signal)
      await refreshRequest(sub, requestId, { contractOverride: { id, pkg: next.package }, checkpoints })
    }
  }

  async function ensureSkeleton(folderRel) {
    await fsp.mkdir(abs(folderRel), { recursive: true })
    for (const dir of SKELETON_DIRS) await fsp.mkdir(abs(joinRel(folderRel, dir)), { recursive: true })
  }

  async function apply({ kind, id, prev, next, ctx }) {
    if (kind === 'contract') return applyContract({ id, prev, next, ctx })
    return applyRequest({ id, prev, next, ctx })
  }

  return {
    apply, downloader, planFileMoves, convergeMoves, inspectLocal, moveFile, pruneFolder, relocateTree, freeRel, abs, tryReuse, scanReuse, ensureScan,
    settleRequest, refreshRequest, loadEntry, knownFileIds, wantedRecords, watch, registry, config, syncDir, pointer, flushPointer,
  }
}
