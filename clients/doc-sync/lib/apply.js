// `apply` для заявок: шаги 4–6 цикла (ТЗ, п. 5.3) — сравнить пакет с локальным состоянием, скачать новые файлы, разложить
// по папкам, обновить карточку, переписку и историю. Подключается в runner.js фабрикой makeApply (интерфейс — шапка cycle.js).
//
// ── Запись файла в раскладке (layout.files[<id файла>]) — для этапа 6б ───────────────────────────────────────────────
//   layout = { folder: '<объект>/<контрагент>/ID 1051 — ДС' | null,   папка заявки от корня архива, «/»
//              files: { '<id>': FileRecord },
//              oldFolders: ['…'] }     прежние папки заявки, из которых ещё не всё перенесено (удаляются, когда опустеют)
//   FileRecord = {
//     name, category, section        имя на портале, категория, раздел ('concept' | 'uploads' | 'chat') по последнему пакету
//     base                           желаемое имя, из которого получен path (после санитизации, без приписок): сравнивается
//                                    с новым желаемым, чтобы заметить переименование на портале
//     path                           где файл лежит СЕЙЧАС (от корня архива, «/») или null, если байтов в папке нет
//     size, mtimeMs, sha256          локальная копия: размер, время изменения и SHA-256 полученных байтов (посчитан программой;
//                                    при `sha256: null` в пакете запоминается здесь)
//     declared                       SHA-256 из пакета на момент решения (или null)
//     etag                           ETag объекта при скачивании (null — копия с локального файла)
//     state                          'ok'                  байты получены и проверены
//                                    'hash-mismatch'       байты сохранены, отпечаток не совпал с заявленным (конечное состояние;
//                                                          поле mismatch: 'sha256' | 'size'); новая загрузка — только при смене
//                                                          declared в пакете или ETag объекта
//                                    'changed-in-storage'  409: объект в хранилище изменён, байтов нет
//                                    'missing-in-storage'  410: объекта в хранилище нет, байтов нет
//                                    'not-found'           404: файла из пакета нет на портале, пакет нужно перечитать
//     nextTryAt                      ISO: не раньше этого времени пробовать скачать снова (409 и 404 — сразу, 410 — через сутки)
//     goneAt                         ISO: когда файл исчез из пакета (удалён или заменён на портале); тогда путь — в «9. Редакции»
//     modifiedOnPc, pendingMove      флаги для 6б: файл изменён сотрудником (не трогать); перенос не удался (занят) или отложен
//   }
// Желаемое положение не хранится: оно каждый раз вычисляется по пакету и настройкам (layout.js, planNames), поэтому записи не
// устаревают. Шаг 0 (6б) вызывает те же planFileMoves и convergeMoves.
//
// Правила, которые держит apply:
//   • Ничто локальное не удаляется. Исчезнувший с портала файл переносится в «9. Редакции» под именем
//     `<имя> (до <дата>).<расширение>`. Удаляются только свои .part и пустые папки, которые программа освободила.
//   • Сбой одного файла с 409, 410, 404 или несовпадением хеша пакет принять не мешает (ТЗ, п. 5.3). Сетевые сбои и 5xx
//     пробрасываются: пакет не принимается, следующий цикл продолжит с места обрыва (.part, контрольные точки раскладки).
//   • Контрольная точка раскладки пишется после каждого файла: после обрыва скачанное и разложенное известно.
//   • apply идемпотентен: повтор на том же пакете ничего не качает, не переименовывает и не переписывает файлы.
//   • Файлы раздела «5. Основания и согласования» (записи реестра) — этап 6б. apply для записи реестра только обновляет
//     карточку заявки, из которой она создана (номер и дата записи в разделе «Запись реестра»).
import fs from 'node:fs'
import path from 'node:path'
import { isPlainObject, throwIfAborted } from './util.js'
import { createDownloader, hashFile } from './download.js'
import {
  CARD_FILE, CORRESPONDENCE_FILE, DISCUSSION_DIR, HISTORY_DIR, HISTORY_FILE, SECTIONS, SKELETON_DIRS,
  baseOfRel, dirOfRel, foldKey, joinRel, nameBudget, planNames, requestFolderSegments, revisionName,
  sanitizeName, sectionOf, suffixedName,
} from './layout.js'
import { renderCard, renderCorrespondence, renderHistory, writeIfChanged } from './render.js'

export const GONE_RETRY_MS = { 'missing-in-storage': 24 * 3600 * 1000, 'changed-in-storage': 0, 'not-found': 0 }
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES'])

export function normalizeLayout(raw) {
  const layout = isPlainObject(raw) ? structuredClone(raw) : {}
  if (typeof layout.folder !== 'string') layout.folder = null
  if (!isPlainObject(layout.files)) layout.files = {}
  if (!Array.isArray(layout.oldFolders)) layout.oldFolders = []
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

export function createEngine({ api, log, config }, { fsp = fs.promises } = {}) {
  const root = config.root
  const syncDir = path.join(root, '.sync')
  const rootLength = root.length
  const downloader = createDownloader({ api, syncDir, log, limit: config.downloads ?? 4, fsp })
  const abs = (rel) => path.join(root, ...rel.split('/'))
  const warned = new Set()
  const warnOnce = (event, fields) => {
    const key = `${event}:${JSON.stringify(fields)}`
    if (warned.has(key)) return
    warned.add(key)
    log.warn(event, fields)
  }
  const exists = (rel) => fsp.lstat(abs(rel)).then(() => true, (err) => { if (err?.code === 'ENOENT') return false; throw err })

  // ── Локальные файлы ───────────────────────────────────────────────────────────────────────────────────────────────
  // Свободное имя на диске: желаемое, иначе с припиской ID (посторонний файл с таким именем не затираем).
  async function freeRel(planned, id, base, currentRel = null) {
    const dir = dirOfRel(planned)
    const budget = nameBudget(rootLength, dir)
    const candidates = [baseOfRel(planned), suffixedName(base, ` (ID ${String(id).slice(0, 8)})`, budget), suffixedName(base, ` (ID ${id})`, budget)]
    for (const name of candidates) {
      const rel = joinRel(dir, name)
      if ((currentRel && foldKey(rel) === foldKey(currentRel)) || !(await exists(rel))) return rel
    }
    for (let n = 2; ; n++) {
      const rel = joinRel(dir, suffixedName(base, ` (ID ${id}) (${n})`, budget))
      if (!(await exists(rel))) return rel
    }
  }

  // Размер и время изменения как в записи — файл не тронут. Иначе решает SHA-256 (ТЗ, п. 5.5).
  // Возвращает 'ok' | 'missing' | 'modified'; при 'ok' обновляет size и mtimeMs в записи.
  async function inspectLocal(rec) {
    let st
    try {
      st = await fsp.stat(abs(rec.path))
    } catch (err) {
      if (err?.code === 'ENOENT') return 'missing'
      throw err
    }
    if (st.size === rec.size && Math.floor(st.mtimeMs) === Math.floor(rec.mtimeMs)) return 'ok'
    const { sha256 } = await hashFile(abs(rec.path))
    if (sha256 !== rec.sha256) return 'modified'
    rec.size = st.size
    rec.mtimeMs = st.mtimeMs
    return 'ok'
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

  // Пустые папки, которые программа освободила: дерево из одних пустых папок снимается снизу вверх, затем пустые
  // родители выше (но не корень архива). Папка с файлом — хоть одним — остаётся целиком.
  async function pruneEmptyTree(dir) {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (err) {
      if (err?.code === 'ENOENT') return true
      throw err
    }
    for (const entry of entries) if (entry.isDirectory()) await pruneEmptyTree(path.join(dir, entry.name))
    try {
      await fsp.rmdir(dir)
      return true
    } catch (err) {
      if (['ENOTEMPTY', 'EEXIST', 'EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) return false
      if (err?.code === 'ENOENT') return true
      throw err
    }
  }
  async function pruneFolder(rel) {
    if (!(await pruneEmptyTree(abs(rel)))) return false
    for (let parent = dirOfRel(rel); parent; parent = dirOfRel(parent)) {
      try {
        await fsp.rmdir(abs(parent))
      } catch {
        break
      }
    }
    return true
  }

  // ── Повторное использование по SHA-256 ────────────────────────────────────────────────────────────────────────────
  // Карта «SHA-256 → ссылки на файлы» строится один раз за процесс из буфера и дополняется по ходу. Путь в ней не
  // хранится: он берётся из живой раскладки в момент использования, поэтому карта не устаревает от переносов.
  const reuse = { map: new Map(), scanned: false }
  const usable = (rec) => rec?.state === 'ok' && rec.path && rec.sha256 && !rec.modifiedOnPc
  const addReuse = (sha, ref) => {
    if (!sha) return
    if (!reuse.map.has(sha)) reuse.map.set(sha, new Map())
    reuse.map.get(sha).set(`${ref.id}:${ref.fileId}`, ref)
  }
  async function scanReuse(ctx) {
    if (reuse.scanned) return
    reuse.scanned = true
    for (const entity of ctx.buffer.listEntities('request')) {
      const record = await ctx.buffer.readEntity('request', entity.id)
      for (const [fileId, rec] of Object.entries(record?.layout?.files ?? {})) if (usable(rec)) addReuse(rec.sha256, { id: entity.id, fileId })
    }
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
  }
  // Копия по SHA-256 из локального файла: источник пересчитывается при копировании; не совпал — не используется.
  async function tryReuse(file, current, ctx) {
    await scanReuse(ctx)
    const refs = reuse.map.get(file.sha256)
    if (!refs) return null
    for (const [key, ref] of [...refs]) {
      if (ref.id === current.id && ref.fileId === file.id) continue
      const rec = ref.id === current.id ? current.layout.files[ref.fileId] : (await ctx.buffer.readEntity('request', ref.id))?.layout?.files?.[ref.fileId]
      if (!usable(rec) || rec.sha256 !== file.sha256) {
        refs.delete(key)
        continue
      }
      const copy = await downloader.copyForReuse({ id: file.id, src: abs(rec.path), size: file.size, sha256: file.sha256, signal: ctx.signal })
      if (copy.ok) return { status: 'ok', part: copy.part, size: copy.size, sha256: copy.sha256, etag: null, downloads: 0, reused: true }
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
  // Элементы для planNames: файлы пакета в своих разделах и исчезнувшие (с байтами) в «9. Редакции».
  function planItems(pkg, layout, pinned) {
    const files = [...(pkg.files ?? [])].sort(byUpload)
    const inPackage = new Set(files.map((f) => f.id))
    const items = files.map((f) => {
      const rec = layout.files[f.id]
      return { id: f.id, dir: joinRel(layout.folder, ...SECTIONS[sectionOf(f)]), base: sanitizeName(f.name), current: rec?.path ?? null, placedBase: rec?.base ?? null, pinned: pinned.has(f.id) }
    })
    for (const [id, rec] of Object.entries(layout.files).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (inPackage.has(id) || !rec.goneAt || !rec.path) continue
      items.push({ id, dir: joinRel(layout.folder, ...SECTIONS.revisions), base: revisionName(rec.name, rec.goneAt), current: rec.path, placedBase: rec.base ?? null, pinned: pinned.has(id) })
    }
    return items
  }
  const planFileMoves = (pkg, layout, pinned = new Set()) => planNames(planItems(pkg, layout, pinned), { rootLength })

  // Свести положение файлов к желаемому (переименование на портале, уход в «9. Редакции», смена папки заявки).
  // Файл, изменённый на ПК, и занятый файл остаются на месте с отметкой pendingMove (их переносит шаг 0, этап 6б).
  async function convergeMoves({ pkg, layout, pinned, stats }) {
    const plan = planFileMoves(pkg, layout, pinned)
    const names = new Map((pkg.files ?? []).map((f) => [f.id, f.name]))
    let changed = false
    for (const [id, rec] of Object.entries(layout.files)) {
      if (!rec.path) continue
      const target = plan.get(id)
      if (!target || target.rel === rec.path) {
        if (target?.kept && rec.pendingMove) delete rec.pendingMove
        continue
      }
      if (rec.modifiedOnPc) {
        rec.pendingMove = true
        pinned.add(id)
        stats.pending++
        continue
      }
      const verdict = await inspectLocal(rec)
      if (verdict === 'missing') {
        log.warn('file_missing_locally', { fileId: id })
        rec.path = null
        delete rec.pendingMove
        changed = true
        continue
      }
      if (verdict === 'modified') {
        rec.modifiedOnPc = true
        rec.pendingMove = true
        pinned.add(id)
        stats.pending++
        changed = true
        continue
      }
      const destination = await freeRel(target.rel, id, target.base, rec.path)
      const result = await moveFile(rec.path, destination)
      if (result === 'busy') {
        rec.pendingMove = true
        pinned.add(id)
        stats.pending++
        changed = true
        continue
      }
      log.info('file_moved', { fileId: id })
      rec.path = destination
      rec.base = target.base
      if (names.has(id)) rec.name = names.get(id)
      delete rec.pendingMove
      stats.moved++
      changed = true
    }
    return changed
  }

  // ── apply заявки ──────────────────────────────────────────────────────────────────────────────────────────────────
  async function applyRequest({ id, next, ctx }) {
    const pkg = next.package
    const req = pkg.request
    const signal = ctx.signal
    const nowIso = ctx.now().toISOString()
    const layout = normalizeLayout(ctx.layout)
    const stats = { downloaded: 0, reused: 0, gone: 0, moved: 0, pending: 0, mismatch: 0, changedInStorage: 0, missingInStorage: 0, notFound: 0 }
    const checkpoint = () => ctx.checkpointLayout(structuredClone(layout))
    const current = { id, layout }

    // 1. Папка заявки. Смена объекта, контрагента, типа или имени папки объекта: прежняя папка запоминается, файлы
    // переносятся по одному ниже, опустевшая папка удаляется. Различие только в регистре — та же папка в Windows.
    let folderRel = requestFolderSegments(req, config.objectFolders, warnOnce).join('/')
    if (layout.folder && foldKey(layout.folder) === foldKey(folderRel)) folderRel = layout.folder
    else if (layout.folder && !layout.oldFolders.includes(layout.folder)) layout.oldFolders.push(layout.folder)
    layout.oldFolders = layout.oldFolders.filter((old) => foldKey(old) !== foldKey(folderRel))
    layout.folder = folderRel

    // 2. Записи по пакету: категории, возврат в пакет, исчезновение.
    const files = [...(pkg.files ?? [])].sort(byUpload)
    const inPackage = new Set(files.map((f) => f.id))
    for (const f of files) {
      const rec = layout.files[f.id]
      if (!rec) continue
      rec.category = f.category
      rec.section = sectionOf(f)
      if (rec.goneAt) rec.goneAt = null
      if (rec.state === 'ok' && f.sha256) {
        if (f.sha256 === rec.sha256) rec.declared = f.sha256
        else {
          // Портал посчитал SHA-256 позже, и он не совпал с полученными байтами: это то же «отпечаток не совпал».
          rec.state = 'hash-mismatch'
          rec.declared = f.sha256
          rec.mismatch = 'sha256'
          stats.mismatch++
          log.warn('file_hash_mismatch', { fileId: f.id, declared: f.sha256, actual: rec.sha256 })
        }
      } else if (rec.state === 'hash-mismatch' && f.sha256 && f.sha256 === rec.sha256) {
        // Заявленный отпечаток исправили на сервере и он теперь равен нашим байтам: файл верный.
        rec.state = 'ok'
        rec.declared = f.sha256
        delete rec.mismatch
      }
    }
    for (const [fileId, rec] of Object.entries(layout.files)) {
      if (inPackage.has(fileId) || rec.goneAt) continue
      rec.goneAt = nowIso
      stats.gone++
      log.info('file_gone_from_portal', { fileId })
    }

    // 3. Что лежит на месте, а что нужно перенести: уход в «9. Редакции», переименование, смена папки заявки.
    const pinned = new Set(Object.entries(layout.files).filter(([, rec]) => rec.modifiedOnPc).map(([fileId]) => fileId))
    if (await convergeMoves({ pkg, layout, pinned, stats })) await checkpoint()

    // 4. Файлы, которые нужно получить: новые, без байтов (если пора), с «отпечаток не совпал» при смене условий.
    const jobs = []
    for (const f of files) {
      const rec = layout.files[f.id]
      if (!rec || !rec.path) {
        if (rec && rec.nextTryAt && rec.nextTryAt > nowIso) continue
        jobs.push({ file: f, reset: false })
      } else if (rec.state === 'hash-mismatch' && !rec.modifiedOnPc) {
        if ((f.sha256 ?? null) !== (rec.declared ?? null)) jobs.push({ file: f, reset: true })
        else if (rec.etag) {
          // Конечное состояние: не качаем, пока не сменится ETag объекта. Спрашивает только HEAD, содержимое не читается.
          const etag = await downloader.headEtag(f.id, { signal })
          if (etag && etag !== rec.etag) jobs.push({ file: f, reset: true })
        }
      }
    }

    const plan = planFileMoves(pkg, layout, pinned)
    await ensureSkeleton(folderRel)
    const place = async (file, rec, got, reset) => {
      const planned = plan.get(file.id)
      const overwrite = reset && rec?.path
      const destination = overwrite ? rec.path : await freeRel(planned.rel, file.id, planned.base)
      try {
        await downloader.placePart(file.id, abs(destination), { overwrite: !!overwrite })
      } catch (err) {
        if (overwrite && BUSY.has(err?.code)) {
          log.warn('file_replace_busy', { fileId: file.id })
          return
        }
        throw err
      }
      const st = await fsp.stat(abs(destination))
      const mismatch = got.status === 'mismatch'
      layout.files[file.id] = {
        ...(rec ?? {}),
        name: file.name, category: file.category, section: sectionOf(file), base: overwrite ? rec.base : planned.base,
        path: destination, size: st.size, mtimeMs: st.mtimeMs, sha256: got.sha256, declared: file.sha256 ?? null, etag: got.etag ?? null,
        state: mismatch ? 'hash-mismatch' : 'ok', goneAt: null, nextTryAt: null,
      }
      if (mismatch) {
        layout.files[file.id].mismatch = got.reason
        stats.mismatch++
      } else delete layout.files[file.id].mismatch
      if (got.reused) stats.reused++
      else stats.downloaded++
      if (!mismatch) addReuse(got.sha256, { id, fileId: file.id })
      await checkpoint()
    }
    const withoutBytes = (file, rec, state, got) => {
      if (rec?.path) return // уже есть байты (новая загрузка не удалась): состояние файла не меняем
      const wait = GONE_RETRY_MS[state]
      layout.files[file.id] = {
        name: file.name, category: file.category, section: sectionOf(file), base: null, path: null, size: file.size ?? null, mtimeMs: null,
        sha256: null, declared: file.sha256 ?? null, etag: null, state, goneAt: null, nextTryAt: new Date(ctx.now().getTime() + wait).toISOString(),
      }
      log.warn('file_not_received', { fileId: file.id, state, http: got.http ?? null, code: got.code ?? null })
    }

    const worker = async ({ file, reset }) => {
      throwIfAborted(signal)
      const rec = layout.files[file.id]
      let got = file.sha256 ? await tryReuse(file, current, ctx) : null
      got ??= await downloader.fetchFile({ id: file.id, size: file.size, sha256: file.sha256 ?? null, signal })
      if (got.status === 'ok' || got.status === 'mismatch') return place(file, rec, got, reset)
      if (got.status === 'changed') stats.changedInStorage++
      else if (got.status === 'missing') stats.missingInStorage++
      else stats.notFound++
      withoutBytes(file, rec, got.status === 'changed' ? 'changed-in-storage' : got.status === 'missing' ? 'missing-in-storage' : 'not-found', got)
      await checkpoint()
      return undefined
    }
    try {
      await runPool(jobs, config.downloads ?? 4, worker)
    } finally {
      // Что успели — зафиксировано после каждого файла; здесь только страховка для файлов без байтов.
      await checkpoint().catch(() => {})
    }

    // 5. Карточка, переписка, история; прежние папки.
    for (const old of layout.oldFolders) await moveMarkdown(old, folderRel)
    const contract = req.contractId ? await ctx.getPackage('contract', req.contractId) : null
    await writeOwnedFiles({ pkg, layout, contract, missingSince: ctx.reason === 'missing' ? ctx.missingSince : null })
    const remaining = []
    for (const old of layout.oldFolders) if (!(await pruneFolder(old))) remaining.push(old)
    layout.oldFolders = remaining
    for (const [fileId, rec] of Object.entries(layout.files)) if (rec.goneAt) await downloader.discard(fileId)

    const refetchPackage = Object.values(layout.files).some((rec) => rec.state === 'not-found' && !rec.goneAt)
    log.info('request_applied', { number: req.number, reason: ctx.reason, files: files.length, ...stats })
    return { layout, marks: { refetchPackage } }
  }

  // Файлы программы: карточка, переписка, история. Записываются только при изменении содержимого (render.js).
  async function writeOwnedFiles({ pkg, layout, contract = null, missingSince = null }) {
    const folderRel = layout.folder
    const tempDir = syncDir
    const written = [
      await writeIfChanged({ file: abs(joinRel(folderRel, CARD_FILE)), text: renderCard({ pkg, layout, contract, missingSince }), tempDir, fsp }),
      await writeIfChanged({ file: abs(joinRel(folderRel, DISCUSSION_DIR, CORRESPONDENCE_FILE)), text: renderCorrespondence({ pkg, layout }), tempDir, fsp }),
      await writeIfChanged({ file: abs(joinRel(folderRel, HISTORY_DIR, HISTORY_FILE)), text: renderHistory({ pkg }), tempDir, fsp }),
    ]
    return written.filter(Boolean).length
  }

  // Запись реестра изменилась: карточка заявки, из которой она создана, показывает её номер и дату — обновляется сразу, не
  // дожидаясь изменения самой заявки. Раскладка файлов записей и раздел «5. Основания и согласования» — этап 6б.
  async function applyContract({ next, ctx }) {
    const requestId = next.package?.contract?.requestId
    if (!requestId) return
    const record = await ctx.buffer.readEntity('request', requestId)
    if (!record?.layout?.folder || record.package?.request?.contractId !== next.package.contract.id) return
    await writeOwnedFiles({ pkg: record.package, layout: normalizeLayout(record.layout), contract: next.package, missingSince: record.marks?.missingSince ?? null })
  }

  async function ensureSkeleton(folderRel) {
    await fsp.mkdir(abs(folderRel), { recursive: true })
    for (const dir of SKELETON_DIRS) await fsp.mkdir(abs(joinRel(folderRel, dir)), { recursive: true })
  }

  // Принадлежащие программе .md переезжают вместе с папкой (rename поверх), а не копируются: в прежней папке ничего не
  // остаётся от программы и она может опустеть.
  async function moveMarkdown(oldFolder, newFolder) {
    for (const rel of [CARD_FILE, joinRel(DISCUSSION_DIR, CORRESPONDENCE_FILE), joinRel(HISTORY_DIR, HISTORY_FILE)]) {
      const from = joinRel(oldFolder, rel)
      if (!(await exists(from))) continue
      await fsp.mkdir(path.dirname(abs(joinRel(newFolder, rel))), { recursive: true })
      try {
        await fsp.rename(abs(from), abs(joinRel(newFolder, rel)))
      } catch (err) {
        if (!BUSY.has(err?.code)) throw err
      }
    }
  }

  async function apply({ kind, id, next, ctx }) {
    if (kind === 'contract') return applyContract({ next, ctx })
    return applyRequest({ id, next, ctx })
  }

  return { apply, downloader, planFileMoves, convergeMoves, inspectLocal, moveFile, pruneFolder, freeRel, abs, tryReuse, scanReuse }
}
