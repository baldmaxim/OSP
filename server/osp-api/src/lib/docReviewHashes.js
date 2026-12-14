// SHA-256 файлов заявок на проверку ДП/ДС и записей реестра на сервере (ТЗ «API выгрузки заявок ДП/ДС», п. 4.5 и 7.6).
//
// Отпечаток (s3_documents.sha256) заявляет браузер при подтверждении загрузки, и не всегда: у старых файлов и файлов больше 256 МБ
// его нет (src/api/ospFiles.js), а сервер заявленное значение не проверяет. Программа на ПК сверяет скачанные байты с отпечатком из
// пакета, поэтому сервер досчитывает пустые отпечатки и умеет сверить записанные с байтами. Общая логика для команды
// (src/doc-review-cli.js) и такта службы (createDocReviewHashTick, src/app.js).
//
//   const hashes = createDocReviewHashes({ db, s3, bucket, isReadOnly })
//   await hashes.plan({ limit })            // пробный режим: только база, хранилище не трогается
//   await hashes.backfill({ limit, maxFiles, maxBytes, exclude, signal })
//   await hashes.verify({ limit, fix })
//
// Правила:
//   • отбор — s3_documents с owner_type заявки или записи реестра; для расчёта — sha256 пуст и строка старше часа (ссылка на загрузку
//     действует 15 минут: повтор подтверждения загрузки с тем же ключом операции сравнивает и отпечаток, и новая строка с хешем,
//     записанным сервером, не должна опередить повтор); устойчивый порядок (created_at, id) и курсор по нему внутри запуска;
//   • байты читаются ОДНИМ GetObject с IfMatch: <content_etag> (у файла без отпечатка объекта — без условия) и хешируются потоком, файл
//     в память целиком не читается; заявленный размер сверяется с ContentLength до чтения и с числом прочитанных байтов;
//   • подмена (412), отсутствие объекта (404) и несовпадение размера не пишутся — только попадают в отчёт;
//   • запись — служебная операция (db.write(null): auth.uid() пуст, триггер s3_documents_user_guard и прочие защиты строки её
//     пропускают, как и правило по строкам, — отметка osp:internal), условная: «set sha256 = $2 where id = $1 and sha256 is null»,
//     параллельный запуск ничего не перезапишет; перед каждой записью — барьер записи (закрыт — остановка, запись не выполняется);
//   • проверка (verify) сверяет записанные значения; исправление — только с fix, и только у строк с отпечатком объекта (иначе
//     подменённый объект узаконил бы себя): запись условная — «set sha256 = $2 where id = $1 and sha256 = $3».
// Отчёт — счётчики и идентификаторы строк; имён файлов, ключей хранилища и содержимого в нём нет.
import { createHash } from 'node:crypto'
import { GetObjectCommand } from '@aws-sdk/client-s3'

export const HASH_OWNER_TYPES = Object.freeze(['doc_check_request', 'contract'])
export const MIN_AGE_MS = 60 * 60 * 1000
const GIB = 1024 ** 3
export const TICK_DEFAULTS = Object.freeze({
  intervalMs: 60 * 60 * 1000,
  firstDelayMs: 10 * 60 * 1000,
  maxFiles: 20,
  maxBytes: 2 * GIB,
  maxRunMs: 30 * 60 * 1000,
  quarantineMs: 6 * 60 * 60 * 1000,
  quarantineMax: 500,
})
const BATCH = 50
const STORAGE_FAIL_LIMIT = 3

const statusOf = (err) => err?.$metadata?.httpStatusCode
const objectMissing = (err) => err?.name === 'NotFound' || err?.name === 'NoSuchKey' || statusOf(err) === 404
const preconditionFailed = (err) => err?.name === 'PreconditionFailed' || statusOf(err) === 412
const isAbort = (err) => err?.name === 'AbortError' || err?.code === 'ABORT_ERR'
const codeOf = (err) => String(err?.name || err?.code || 'Error').replace(/[^\w.-]/g, '').slice(0, 40) || 'Error'

// Пустой отчёт. Идентификаторы — в массивах, счётчики — числами.
export function emptyReport() {
  return {
    processed: 0,
    bytes: 0,
    written: [],
    raced: [],
    changed: [],
    missing: [],
    sizeMismatch: [],
    failed: [], // [{ id, code }]
    checked: 0,
    same: 0,
    different: [],
    fixed: [],
    notFixed: [],
    stopped: null, // null | 'limit' | 'bytes' | 'deadline' | 'read_only' | 'storage' | 'aborted'
  }
}

// Строк, которым нужно решение владельца: объект изменён, нет в хранилище, размер не совпал, записанный хеш неверен и не исправлен.
export const needsAttention = (r) => r.changed.length + r.missing.length + r.sizeMismatch.length + r.different.length - r.fixed.length

// $1 — владельцы, $2 и $3 — курсор (created_at как текст и id), $4 — исключённые id, $5 — размер порции, $6 (только для расчёта) —
// возраст строки в мс.
const CANDIDATES = (verify) => `
select id, s3_key, size_bytes, content_etag, ${verify ? 'sha256' : 'null::text as sha256'}, created_at::text as cursor_at
  from public.s3_documents
 where owner_type = any($1::text[])
   and ${verify ? 'sha256 is not null' : `sha256 is null and created_at < now() - ($6::bigint * interval '1 millisecond')`}
   and ($2::text is null or (created_at, id) > ($2::text::timestamptz, $3::uuid))
   and not (id = any($4::uuid[]))
 order by created_at, id
 limit $5`

export function createDocReviewHashes({ db, s3, bucket, isReadOnly = () => false, options = {} }) {
  const o = { minAgeMs: MIN_AGE_MS, batch: BATCH, ...options }

  // Пробный режим: счётчики по базе. Хранилище не трогается вовсе — ни HeadObject, ни GetObject: пробный запуск не должен читать
  // сотни мегабайт ради цифры, а подмену и отсутствие объекта покажет сам пересчёт.
  async function plan({ limit = null } = {}) {
    return db.read(null, async (tx) => {
      const cutoff = `now() - ($2::bigint * interval '1 millisecond')`
      const ready = (extra = '') => `from (select size_bytes, content_etag from public.s3_documents
        where owner_type = any($1::text[]) and sha256 is null and created_at < ${cutoff} order by created_at, id ${extra}) t`
      const sums = `select count(*)::int as n, coalesce(sum(size_bytes), 0)::bigint as bytes,
        (count(*) filter (where content_etag is not null))::int as with_etag, (count(*) filter (where size_bytes is null))::int as no_size`
      const all = (await tx.query(`${sums} ${ready()}`, [HASH_OWNER_TYPES, o.minAgeMs])).rows[0]
      const part = limit ? (await tx.query(`${sums} ${ready('limit $3')}`, [HASH_OWNER_TYPES, o.minAgeMs, limit])).rows[0] : all
      const rest = (await tx.query(`select (count(*) filter (where sha256 is null and created_at >= ${cutoff}))::int as too_new,
        (count(*) filter (where sha256 is not null))::int as hashed
        from public.s3_documents where owner_type = any($1::text[])`, [HASH_OWNER_TYPES, o.minAgeMs])).rows[0]
      const pick = (r) => ({ files: r.n, bytes: Number(r.bytes), withEtag: r.with_etag, noEtag: r.n - r.with_etag, noSize: r.no_size })
      return { ready: pick(all), selected: pick(part), tooNew: rest.too_new, hashed: rest.hashed }
    })
  }

  // Строка следующей порции: курсор (created_at, id) идёт по запуску, поэтому строки, которым хеш не записан, не зацикливают отбор.
  const nextBatch = (verify, after, count, exclude) => db.read(null, async (tx) => (await tx.query(CANDIDATES(verify), [
    HASH_OWNER_TYPES, after?.at ?? null, after?.id ?? null, [...exclude], count, ...(verify ? [] : [o.minAgeMs])])).rows)

  // Один GetObject: хеш потоком. → { hash, bytes } | { status: 'changed' | 'missing' | 'size_mismatch' | 'failed' | 'aborted', code? }
  async function digest(row, signal) {
    const size = row.size_bytes == null ? null : Number(row.size_bytes)
    let object
    try {
      object = await s3.send(new GetObjectCommand({
        Bucket: bucket, Key: row.s3_key, ...(row.content_etag ? { IfMatch: row.content_etag } : {}),
      }), signal ? { abortSignal: signal } : undefined)
    } catch (err) {
      if (signal?.aborted || isAbort(err)) return { status: 'aborted' }
      if (preconditionFailed(err)) return { status: 'changed' }
      if (objectMissing(err)) return { status: 'missing' }
      return { status: 'failed', code: codeOf(err) }
    }
    const body = object?.Body
    try {
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') return { status: 'failed', code: 'NoBody' }
      // Хранилище без поддержки If-Match не должно подсунуть другой объект: ETag ответа сверяется с записанным отпечатком.
      if (row.content_etag && typeof object.ETag === 'string' && object.ETag !== row.content_etag) return { status: 'changed' }
      const declared = Number(object.ContentLength)
      if (size !== null && Number.isFinite(declared) && declared !== size) return { status: 'size_mismatch' }
      const hash = createHash('sha256')
      let bytes = 0
      for await (const chunk of body) {
        bytes += chunk.length
        if (size !== null && bytes > size) return { status: 'size_mismatch', bytes }
        hash.update(chunk)
      }
      if (size !== null && bytes !== size) return { status: 'size_mismatch', bytes }
      return { hash: hash.digest('hex'), bytes }
    } catch (err) {
      if (signal?.aborted || isAbort(err)) return { status: 'aborted' }
      return { status: 'failed', code: codeOf(err) }
    } finally {
      body?.destroy?.()
    }
  }

  // Условная служебная запись: ничего не перезапишет у параллельного запуска и у строки, изменённой после чтения.
  const save = (id, hash, previous) => db.write(null, async (tx) => (previous === null
    ? await tx.query('update public.s3_documents set sha256 = $2 where id = $1 and sha256 is null', [id, hash])
    : await tx.query('update public.s3_documents set sha256 = $2 where id = $1 and sha256 = $3', [id, hash, previous])).rowCount === 1)

  // Общий обход порции. verify — сверка записанных значений; fix — исправление в ней.
  async function walk({ verify = false, fix = false, limit = null, maxFiles = limit, maxBytes = Infinity, exclude = new Set(), signal = null, deadlineAt = Infinity, now = () => performance.now() }) {
    const report = emptyReport()
    const writes = !verify || fix
    if (writes && isReadOnly()) { report.stopped = 'read_only'; return report }
    let after = null
    let planned = 0
    let storageFails = 0
    for (;;) {
      const room = maxFiles == null ? o.batch : Math.min(o.batch, maxFiles - report.processed)
      if (room <= 0) { report.stopped = 'limit'; return report }
      const rows = await nextBatch(verify, after, room, exclude)
      if (!rows.length) return report
      for (const row of rows) {
        after = { at: row.cursor_at, id: row.id }
        if (signal?.aborted) { report.stopped = 'aborted'; return report }
        if (now() > deadlineAt) { report.stopped = 'deadline'; return report }
        const size = row.size_bytes == null ? 0 : Number(row.size_bytes)
        // Бюджет по заявленному размеру; первый файл порции берётся всегда, иначе файл больше бюджета не досчитался бы никогда.
        if (report.processed > 0 && Number.isFinite(maxBytes) && planned + size > maxBytes) { report.stopped = 'bytes'; return report }
        planned += size
        report.processed += 1
        const got = await digest(row, signal)
        if (got.status === 'aborted') { report.processed -= 1; report.stopped = 'aborted'; return report }
        if (got.status === 'failed') {
          report.failed.push({ id: row.id, code: got.code })
          if (++storageFails >= STORAGE_FAIL_LIMIT) { report.stopped = 'storage'; return report }
          continue
        }
        storageFails = 0
        if (got.status === 'changed') { report.changed.push(row.id); continue }
        if (got.status === 'missing') { report.missing.push(row.id); continue }
        if (got.status === 'size_mismatch') { report.sizeMismatch.push(row.id); continue }
        report.bytes += got.bytes
        // Служба закрывается: посчитанное не записывается.
        if (signal?.aborted) { report.stopped = 'aborted'; return report }
        if (verify) {
          report.checked += 1
          if (got.hash === row.sha256) { report.same += 1; continue }
          report.different.push(row.id)
          if (!fix) continue
          // Без отпечатка объекта подмену от ошибки заявленного значения не отличить: исправляет владелец вручную.
          if (!row.content_etag) { report.notFixed.push(row.id); continue }
          if (isReadOnly()) { report.stopped = 'read_only'; return report }
          if (await save(row.id, got.hash, row.sha256)) report.fixed.push(row.id)
          else report.raced.push(row.id)
          continue
        }
        if (isReadOnly()) { report.stopped = 'read_only'; return report }
        if (await save(row.id, got.hash, null)) report.written.push(row.id)
        else report.raced.push(row.id)
      }
    }
  }

  return {
    plan,
    backfill: (opts = {}) => walk({ ...opts, verify: false, fix: false }),
    verify: (opts = {}) => walk({ ...opts, verify: true }),
  }
}

// Такт службы: раз в час порция до maxFiles файлов или maxBytes (что раньше), не параллельно сам с собой. Файл, который не удалось
// хешировать (подмена, нет объекта, размер, ошибка чтения), на quarantineMs откладывается: иначе первые N таких файлов навсегда заняли
// бы порцию. Состояние — в памяти службы; после перезапуска файлы просто проверяются снова. Таймеры не держат процесс (unref).
export function createDocReviewHashTick({ hashes, isReadOnly = () => false, log = console, options = {} }) {
  const o = { ...TICK_DEFAULTS, ...options }
  const clock = o.now || Date.now
  const quarantine = new Map()
  const abort = new AbortController()
  let running = null

  const hold = (id) => {
    quarantine.delete(id)
    quarantine.set(id, clock() + o.quarantineMs)
    while (quarantine.size > o.quarantineMax) quarantine.delete(quarantine.keys().next().value)
  }

  async function pass() {
    if (isReadOnly()) return { skipped: 'read_only' }
    const t = clock()
    for (const [id, until] of quarantine) if (until <= t) quarantine.delete(id)
    const report = await hashes.backfill({
      maxFiles: o.maxFiles, maxBytes: o.maxBytes, exclude: new Set(quarantine.keys()), signal: abort.signal,
      deadlineAt: performance.now() + o.maxRunMs,
    })
    for (const id of [...report.changed, ...report.missing, ...report.sizeMismatch, ...report.failed.map((f) => f.id)]) hold(id)
    return report
  }

  function runOnce() {
    running ??= pass().finally(() => { running = null })
    return running
  }

  function tick() {
    if (abort.signal.aborted) return
    runOnce().then((r) => {
      if (r.skipped || !r.processed) return
      log.info({ processed: r.processed, written: r.written.length, bytes: r.bytes, raced: r.raced.length, stopped: r.stopped }, 'doc review hashes')
      if (r.changed.length) log.warn({ ids: r.changed.slice(0, 20), count: r.changed.length }, 'doc review hashes: объект изменён после загрузки, хеш не записан')
      if (r.missing.length) log.warn({ ids: r.missing.slice(0, 20), count: r.missing.length }, 'doc review hashes: нет объекта в хранилище')
      if (r.sizeMismatch.length) log.warn({ ids: r.sizeMismatch.slice(0, 20), count: r.sizeMismatch.length }, 'doc review hashes: размер объекта не совпал с записанным')
      if (r.failed.length) log.warn({ count: r.failed.length, codes: [...new Set(r.failed.map((f) => f.code))] }, 'doc review hashes: ошибка чтения')
    }).catch((err) => log.warn({ code: err?.code, msg: String(err?.message || err).slice(0, 120) }, 'doc review hashes'))
  }

  function start() {
    const first = setTimeout(tick, o.firstDelayMs)
    const timer = setInterval(tick, o.intervalMs)
    first.unref?.()
    timer.unref?.()
    return async () => {
      clearTimeout(first)
      clearInterval(timer)
      abort.abort()
      await running?.catch(() => {})
    }
  }

  return { start, runOnce, quarantined: () => [...quarantine.keys()] }
}
