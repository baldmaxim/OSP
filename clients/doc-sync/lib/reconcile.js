// Шаг 0 цикла (ТЗ, п. 5.3, 5.5): свести локальное состояние к желаемому. Идёт ДО запроса индекса и не зависит от ответа 304,
// поэтому файл, который сотрудник закрыл в Word, переносится, а правка сотрудника замечается и при «изменений на портале нет».
//
// Что делает (всё через тот же движок, что и apply заявки, — apply.js):
//   • по всем принятым заявкам сверяет размер и время изменения каждого скачанного файла с раскладкой (только stat; SHA-256
//     считается лишь при расхождении): правка сотрудника — «изменён на ПК», файл не трогается, оригинал кладётся рядом
//     ` (с портала <дата>)`; удалённый сотрудником файл восстанавливается (копия или скачивание), событие — в журнал;
//   • указатель — подсказка, а не обход срока: заявка со сроком повтора в будущем (410 и 404 — сутки, 5xx — 15 минут, оригинал
//     рядом, метка из интернета) шагом 0 не сводится, пока срок не наступил; «ожидает переноса» у изменённого на ПК файла под
//     прежним именем — отметка карточки, а не работа;
//   • повторяет отложенное: занятые (EBUSY, EPERM) переносы и замены; 409 — каждый цикл, 410 и 404 — раз в сутки (nextTryAt),
//     5xx — через 15 минут; файлы «отпечаток не совпал» — только при смене sha256 в пакете или ETag объекта (HEAD раз в час);
//   • пересчитывает желаемое положение (planFileMoves) по пакету и настройкам: сменился objectFolders — папка заявки
//     переезжает по файлам; записи раскладки не устаревают, потому что в них нет «задач с путями»;
//   • докачивает «.md» к PDF, которых нет рядом (пакет принят программой 1.0.0 — она про пары не знает);
//   • ведёт указатель `.sync/pending.json` (pending.js): где есть незавершённая работа и с какого времени; повреждённый или
//     потерянный файл восстанавливается из записей буфера;
//   • чистит осиротевшие `.part` (ID файла нет ни в одном принятом пакете) — это свои временные файлы программы.
//
// Заявки с контрольной точкой (прерванный apply нового пакета) шаг 0 не трогает: их apply завершится при принятии пакета.
// Ошибка одной заявки не мешает остальным; ошибки шага 0 не мешают циклу и сохранению ETag (cycle.js). Остановка по сигналу,
// отказ ключа и недоступность портала (сеть, 429, 503) прерывают шаг сразу — повторять запросы к недоступному порталу по
// каждой заявке бессмысленно.
import fs from 'node:fs'
import { ApiAuthError, ApiError } from './api.js'
import { engineFor } from './apply.js'
import { foldKey, requestFolderSegments } from './layout.js'
import { itemDue, pointerText, readPointer } from './pending.js'
import { AbortedError, throwIfAborted } from './util.js'

const STAT_CONCURRENCY = 16
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x))
const PORTAL_DOWN = new Set(['network', 'timeout', 'rate_limit', 'unavailable', 'redirect'])

async function pool(items, size, worker) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    for (;;) {
      const item = items[next++]
      if (item === undefined) return
      await worker(item)
    }
  }))
}

export function createReconciler(engine, { log, config, fsp = fs.promises }) {
  const { watch, syncDir, pointer: state } = engine

  // Файлы записей, у которых размер или время изменения не совпали с раскладкой или которых нет на диске.
  async function statScan(ctxSignal, entries, dirty) {
    const tasks = []
    for (const entry of entries) for (const file of entry.files) tasks.push({ entry, file })
    await pool(tasks, STAT_CONCURRENCY, async ({ entry, file }) => {
      if (dirty.has(entry.id)) return
      throwIfAborted(ctxSignal)
      let st
      try {
        st = await fsp.stat(engine.abs(file.path))
      } catch (err) {
        // Нет файла — восстановить; занят или недоступен (EPERM) — не повод для работы: решит следующий цикл.
        if (err?.code === 'ENOENT') dirty.set(entry.id, 'file-missing')
        return
      }
      if (file.size === null || file.mtimeMs === null) return
      if (st.size !== file.size || Math.floor(st.mtimeMs) !== Math.floor(file.mtimeMs)) dirty.set(entry.id, 'file-changed')
    })
  }

  return async function reconcile(ctx) {
    const nowIso = ctx.now().toISOString()
    throwIfAborted(ctx.signal)
    // Корень архива недоступен (диск отключён): иначе все файлы показались бы «удалёнными» и их стали бы восстанавливать.
    const rootStat = await fsp.stat(config.root).catch(() => null)
    if (!rootStat?.isDirectory()) throw new Error('Корневая папка архива недоступна: шаг 0 пропущен, локальные файлы не тронуты')
    await engine.ensureScan(ctx)

    // Записи, которые мог поменять только apply: перечитываются, если запись в буфере стала другой.
    const headers = ctx.buffer.listEntities('request')
    for (const h of headers) {
      const entry = watch.get(h.id)
      if (!entry || entry.hash !== h.hash || entry.acceptedAt !== h.acceptedAt) await engine.loadEntry(ctx, h.id)
    }

    // Указатель: что висело в прошлый раз. Потерянный или повреждённый — пересчитывается из буфера (записи watch уже из него).
    const { pointer, recovered } = await readPointer(syncDir, { fsp })
    if (recovered === 'corrupt' || (recovered === 'missing' && [...watch.values()].some((e) => e.items.length))) {
      log.warn('pending_rebuilt', { reason: recovered })
    }
    // Файла нет или он испорчен — запишем заново из записей буфера; прочитан — запоминаем его содержимое, чтобы зря не переписывать.
    if (pointer) state.text ??= pointerText(pointer)
    else {
      state.text = null
      if (recovered === 'corrupt') await engine.flushPointer(ctx.now(), { force: true })
    }
    const forced = new Set((pointer?.entities ?? []).filter((e) => e.kind === 'request').map((e) => e.id))

    const checkpoints = new Set((await ctx.buffer.listCheckpoints()).map((p) => `${p.kind}:${p.id}`))
    const dirty = new Map()
    const candidates = []
    for (const entry of watch.values()) {
      if (checkpoints.has(`request:${entry.id}`)) continue
      // Указатель — подсказка, а не обход срока: пункт с будущим nextTryAt (410 и 404 — сутки, 5xx — 15 минут) заявку не будит.
      if (forced.has(entry.id) && entry.items.some((i) => !i.periodic && itemDue(i, nowIso))) dirty.set(entry.id, 'pending')
      else if (entry.items.some((i) => itemDue(i, nowIso))) dirty.set(entry.id, 'due')
      else if (entry.folder && foldKey(entry.folder) !== foldKey(requestFolderSegments(entry.request, config.objectFolders).join('/'))) dirty.set(entry.id, 'folder')
      else if (!sameSet(engine.wantedRecords(entry), entry.shown)) dirty.set(entry.id, 'registry')
      else if (entry.pairMissing) dirty.set(entry.id, 'pair-missing')
      else candidates.push(entry)
    }
    await statScan(ctx.signal, candidates, dirty)

    const reasons = {}
    for (const reason of dirty.values()) reasons[reason] = (reasons[reason] ?? 0) + 1
    if (dirty.size) log.info('reconcile_start', { requests: watch.size, dirty: dirty.size, ...reasons })

    const failures = []
    for (const id of [...dirty.keys()].sort()) {
      throwIfAborted(ctx.signal)
      try {
        await engine.refreshRequest(ctx, id, { checkpoints })
        await engine.loadEntry(ctx, id)
      } catch (err) {
        if (err instanceof AbortedError || err instanceof ApiAuthError) throw err
        if (err instanceof ApiError && PORTAL_DOWN.has(err.kind)) throw err
        log.warn('reconcile_request_failed', { id, message: err?.message ?? String(err), code: err?.code ?? null })
        failures.push(err)
      }
    }

    // Осиротевшие .part: ID файла нет ни в одном принятом пакете.
    const known = engine.knownFileIds()
    const removed = await engine.downloader.orphanParts((fileId) => known.has(fileId), { now: ctx.now().getTime() })
    if (removed) log.info('orphan_parts_removed', { count: removed })

    // Указатель на незавершённую работу — из записей буфера.
    await engine.flushPointer(ctx.now())

    if (failures.length) throw new Error(`Шаг 0: сбой у ${failures.length} заявок, первая ошибка: ${failures[0]?.message ?? failures[0]}`)
  }
}

const reconcilers = new WeakMap()
export function makeReconcile(deps, extra) {
  let reconcile = reconcilers.get(deps.api)
  if (!reconcile) {
    reconcile = createReconciler(engineFor(deps, extra), { log: deps.log, config: deps.config, fsp: extra?.fsp })
    reconcilers.set(deps.api, reconcile)
  }
  return reconcile
}
