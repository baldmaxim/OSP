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
//     в память целиком не читается; заявленный размер сверяется с ContentLength до чтения и с числом прочитанных байтов; зависшее
//     после заголовков тело закрывает сторож простоя (idleMs, по умолчанию 60 с): таймауты клиента хранилища на тело не действуют;
//   • подмена (412), отсутствие объекта (404) и несовпадение размера не пишутся — только попадают в отчёт. Такая проверка тело целиком
//     не читает, поэтому в порцию (maxFiles, maxBytes) не входит: её ограничивает maxChecks;
//   • запись — служебная операция (db.write(null): auth.uid() пуст, триггер s3_documents_user_guard и прочие защиты строки её
//     пропускают, как и правило по строкам, — отметка osp:internal), условная: «set sha256 = $2 where id = $1 and sha256 is null»
//     и «строка всё та же, что прочитана» (тот же s3_key, content_etag и size_bytes: удаление и новая загрузка с тем же ключом
//     операции не получат хеш старых байтов); параллельный запуск ничего не перезапишет; перед каждой записью — барьер записи
//     (закрыт — остановка, запись не выполняется);
//   • проверка (verify) сверяет записанные значения; исправление — только с fix, только у строк старше часа (как расчёт) и только у строк
//     с отпечатком объекта (иначе подменённый объект узаконил бы себя): запись условная — «set sha256 = $2 where id = $1 and sha256 = $3».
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
  maxChecks: 200,
  // Временный сбой чтения откладывается на 6 часов, постоянный отказ (подмена, нет объекта, размер) — на сутки.
  quarantineMs: 6 * 60 * 60 * 1000,
  permanentQuarantineMs: 24 * 60 * 60 * 1000,
  quarantineMax: 5000,
})
const BATCH = 50
export const IDLE_MS = 60_000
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
    young: [], // расхождение у строки моложе часа: при fix только в отчёт
    stopped: null, // null | 'limit' | 'bytes' | 'deadline' | 'read_only' | 'storage' | 'aborted'
  }
}

// Строк, которым нужно решение владельца: объект изменён, нет в хранилище, размер не совпал, записанный хеш неверен и не исправлен.
export const needsAttention = (r) => r.changed.length + r.missing.length + r.sizeMismatch.length + r.different.length - r.fixed.length

// $1 — владельцы, $2 и $3 — курсор (created_at как текст и id), $4 — исключённые id, $5 — размер порции, $6 — возраст строки в мс
// (расчёт берёт только строки старше; проверка отмечает их в aged). Порядок: самые старые первыми, при newestFirst — самые новые.
const CANDIDATES = (verify, newestFirst) => `
select id, s3_key, size_bytes, content_etag, ${verify ? 'sha256' : 'null::text as sha256'}, created_at::text as cursor_at,
       (created_at < now() - ($6::bigint * interval '1 millisecond')) as aged
  from public.s3_documents
 where owner_type = any($1::text[])
   and ${verify ? 'sha256 is not null' : `sha256 is null and created_at < now() - ($6::bigint * interval '1 millisecond')`}
   and ($2::text is null or (created_at, id) ${newestFirst ? '<' : '>'} ($2::text::timestamptz, $3::uuid))
   and not (id = any($4::uuid[]))
 order by created_at${newestFirst ? ' desc' : ''}, id${newestFirst ? ' desc' : ''}
 limit $5`

export function createDocReviewHashes({ db, s3, bucket, isReadOnly = () => false, options = {} }) {
  const o = { minAgeMs: MIN_AGE_MS, batch: BATCH, idleMs: IDLE_MS, ...options }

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
  const nextBatch = (verify, newestFirst, after, count, exclude) => db.read(null, async (tx) => (await tx.query(CANDIDATES(verify, newestFirst), [
    HASH_OWNER_TYPES, after?.at ?? null, after?.id ?? null, [...exclude], count, o.minAgeMs])).rows)

  // Один GetObject: хеш потоком. → { hash, bytes } | { status: 'changed' | 'missing' | 'size_mismatch' | 'failed' | 'aborted' | 'deadline'
  // | 'over_budget', code?, bytes? }. bytes есть, только если тело читалось. ctx: signal (остановка службы), deadlineAt и now (срок
  // прохода), exceeds(n) — «n байт не помещаются в остаток бюджета порции» (для файлов без записанного размера).
  async function digest(row, ctx) {
    const { signal } = ctx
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
    // Сторож простоя: таймауты клиента хранилища действуют до получения заголовков, молчащее после них тело ждало бы вечно.
    let idle = null
    let stalled = false
    try {
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') return { status: 'failed', code: 'NoBody' }
      // Хранилище без поддержки If-Match не должно подсунуть другой объект: ETag ответа сверяется с записанным отпечатком.
      if (row.content_etag && typeof object.ETag === 'string' && object.ETag !== row.content_etag) return { status: 'changed' }
      const declared = Number(object.ContentLength)
      if (size !== null && Number.isFinite(declared) && declared !== size) return { status: 'size_mismatch' }
      // Размера в базе нет: бюджет порции считается по длине ответа.
      if (size === null && Number.isFinite(declared) && ctx.exceeds(declared)) return { status: 'over_budget' }
      const arm = () => {
        clearTimeout(idle)
        idle = setTimeout(() => { stalled = true; body.destroy?.() }, o.idleMs)
        idle.unref?.()
      }
      const hash = createHash('sha256')
      let bytes = 0
      arm()
      for await (const chunk of body) {
        arm()
        if (signal?.aborted) return { status: 'aborted' }
        if (ctx.now() > ctx.deadlineAt) return { status: 'deadline' }
        bytes += chunk.length
        if (size !== null && bytes > size) return { status: 'size_mismatch', bytes }
        hash.update(chunk)
      }
      if (stalled) return { status: 'failed', code: 'IdleTimeout' }
      if (size !== null && bytes !== size) return { status: 'size_mismatch', bytes }
      return { hash: hash.digest('hex'), bytes }
    } catch (err) {
      if (signal?.aborted || isAbort(err)) return { status: 'aborted' }
      return { status: 'failed', code: stalled ? 'IdleTimeout' : codeOf(err) }
    } finally {
      clearTimeout(idle)
      body?.destroy?.()
    }
  }

  // Условная служебная запись: ничего не перезапишет у параллельного запуска и у строки, изменённой после чтения — строка должна быть
  // той же, что прочитана (ключ объекта, отпечаток и размер): иначе её успели удалить и загрузить заново с тем же ключом операции.
  const save = (row, hash, previous) => db.write(null, async (tx) => {
    const same = 's3_key = $3 and content_etag is not distinct from $4::text and size_bytes is not distinct from $5::bigint'
    const values = [row.id, hash, row.s3_key, row.content_etag, row.size_bytes]
    const res = previous === null
      ? await tx.query(`update public.s3_documents set sha256 = $2 where id = $1 and sha256 is null and ${same}`, values)
      : await tx.query(`update public.s3_documents set sha256 = $2 where id = $1 and sha256 = $6 and ${same}`, [...values, previous])
    return res.rowCount === 1
  })

  // Общий обход порции. verify — сверка записанных значений; fix — исправление в ней. maxFiles и maxBytes — порция чтения (файлы, у которых
  // тело читалось); проверки, не дошедшие до чтения (подмена, нет объекта, размер по ContentLength), в неё не входят — их число ограничено
  // maxChecks. newestFirst — самые новые первыми (такт: старые «вечные» отказы не заслоняют новые файлы).
  async function walk({ verify = false, fix = false, limit = null, maxFiles = limit, maxChecks = Infinity, maxBytes = Infinity, newestFirst = false,
    exclude = new Set(), signal = null, deadlineAt = Infinity, now = () => performance.now() }) {
    const report = emptyReport()
    const writes = !verify || fix
    if (writes && isReadOnly()) { report.stopped = 'read_only'; return report }
    let after = null
    let planned = 0
    let reads = 0
    let storageFails = 0
    const exceeds = (n) => reads > 0 && Number.isFinite(maxBytes) && planned + n > maxBytes
    for (;;) {
      const room = maxFiles == null ? o.batch : Math.min(o.batch, maxFiles - reads)
      if (room <= 0) { report.stopped = 'limit'; return report }
      const rows = await nextBatch(verify, newestFirst, after, room, exclude)
      if (!rows.length) return report
      for (const row of rows) {
        after = { at: row.cursor_at, id: row.id }
        if (signal?.aborted) { report.stopped = 'aborted'; return report }
        if (now() > deadlineAt) { report.stopped = 'deadline'; return report }
        if (report.processed >= maxChecks) { report.stopped = 'limit'; return report }
        const size = row.size_bytes == null ? null : Number(row.size_bytes)
        // Бюджет по записанному размеру; первый файл порции берётся всегда, иначе файл больше бюджета не досчитался бы никогда.
        if (size !== null && exceeds(size)) { report.stopped = 'bytes'; return report }
        report.processed += 1
        const got = await digest(row, { signal, deadlineAt, now, exceeds })
        if (got.status === 'aborted' || got.status === 'deadline' || got.status === 'over_budget') {
          report.processed -= 1
          report.stopped = got.status === 'over_budget' ? 'bytes' : got.status
          return report
        }
        const cheap = got.status === 'changed' || got.status === 'missing' || (got.status === 'size_mismatch' && got.bytes === undefined)
        if (!cheap) { reads += 1; planned += size ?? got.bytes ?? 0 }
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
          // Правило часа — как у расчёта: у новой строки заявленный отпечаток ещё нужен повтору подтверждения загрузки.
          if (!row.aged) { report.young.push(row.id); continue }
          // Без отпечатка объекта подмену от ошибки заявленного значения не отличить: исправляет владелец вручную.
          if (!row.content_etag) { report.notFixed.push(row.id); continue }
          if (isReadOnly()) { report.stopped = 'read_only'; return report }
          if (await save(row, got.hash, row.sha256)) report.fixed.push(row.id)
          else report.raced.push(row.id)
          continue
        }
        if (isReadOnly()) { report.stopped = 'read_only'; return report }
        if (await save(row, got.hash, null)) report.written.push(row.id)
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

// Такт службы: раз в час порция до maxFiles файлов или maxBytes (что раньше), не параллельно сам с собой. Самые новые файлы — первыми:
// иначе строки, которым хеш не запишется никогда, заслоняли бы их порцией за порцией. Файл, который не удалось хешировать, откладывается:
// постоянный отказ (подмена, нет объекта, размер) на permanentQuarantineMs, временный сбой чтения — на quarantineMs; такие проверки тело
// не читают и порции не занимают (их число за проход — maxChecks). Состояние — в памяти службы; после перезапуска файлы просто
// проверяются снова. Таймеры не держат процесс (unref).
export function createDocReviewHashTick({ hashes, isReadOnly = () => false, log = console, options = {} }) {
  const o = { ...TICK_DEFAULTS, ...options }
  const clock = o.now || Date.now
  const quarantine = new Map()
  const abort = new AbortController()
  let running = null

  const hold = (id, ms) => {
    quarantine.delete(id)
    quarantine.set(id, clock() + ms)
    while (quarantine.size > o.quarantineMax) quarantine.delete(quarantine.keys().next().value)
  }

  async function pass() {
    if (isReadOnly()) return { skipped: 'read_only' }
    const t = clock()
    for (const [id, until] of quarantine) if (until <= t) quarantine.delete(id)
    const report = await hashes.backfill({
      maxFiles: o.maxFiles, maxBytes: o.maxBytes, maxChecks: o.maxChecks, newestFirst: true, exclude: new Set(quarantine.keys()),
      signal: abort.signal, deadlineAt: performance.now() + o.maxRunMs,
    })
    for (const id of [...report.changed, ...report.missing, ...report.sizeMismatch]) hold(id, o.permanentQuarantineMs)
    for (const { id } of report.failed) hold(id, o.quarantineMs)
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
