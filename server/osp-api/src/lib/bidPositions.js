// Позиции ВОР для кабинета подрядчика — заранее, на сервере (миграция 20261204_contractor_self_access).
//
// Подрядчику, зарегистрировавшемуся на сайте, файлы не отдаются: в книге Excel могут быть скрытые листы, служебные колонки
// и что угодно ещё, а для расценки нужны только наименование, ед. изм., объём, структура и особые условия. Служба разбирает
// файлы ВОР тем же кодом, что страница кабинета (shared/bidVor.js), и кладёт результат в закрытую схему; читает его только
// функция bid_positions, с проверкой доступа к тендеру.
//
// Какие файлы: ВОР идущих тендеров и тех, где уже есть заявка или цены с сайта. Новый файл появляется у подрядчика в течение
// такта. Файл не разобрался — запись с причиной, повтор только при новой версии разбора; сбой связи с хранилищем — повтор в
// следующий проход. Бережно к серверу — как src/lib/supplyImport.js: отдельный процесс, потолок памяти, предел файлов и
// времени за проход.
//
// Проход начинается с вопроса базе, знает ли она версию разбора (osp_private.bid_parser_known, миграция 20270420): bid_positions
// не отдаёт позиции разбора чужой версии, и служба, выкаченная раньше миграции, по одной убирала бы ведомости из расценки.
import { fileURLToPath } from 'node:url'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { parseInChild } from './supplyImport.js'
import { validSectionLevel, sameBidPositions } from '../shared/bidPrice.js'
import { packConditions } from '../shared/bidNotes.js'
import { BID_PARSER_VERSION, TRUSTED_PARSER_VERSIONS } from './bidParserVersion.js'

// Версия разбора — в bidParserVersion.js (без зависимостей: её берут и стенды тестов). Меняется вместе с разбором (shared/bidVor.js):
// файлы разберутся заново, в порядке DUE_SQL.
export { BID_PARSER_VERSION }
export const BID_POSITIONS_DEFAULTS = {
  intervalMs: 10 * 60_000,
  firstDelayMs: 120_000,
  maxFilesPerRun: 40,
  maxRunMs: 6 * 60_000,
  maxFileBytes: 25 * 1024 * 1024,
  // Пауза до повтора перечитывания файла с рабочим разбором, у которого оно не удалось (строка status 'ok', error 'stale:<причина>').
  staleRetryMs: 6 * 60 * 60_000,
  parseTimeoutMs: 120_000,
  parseHeapMb: 192,
  downloadTimeoutMs: 60_000,
  maxPositions: 20_000,
  maxStructureRows: 60_000,
}
const VOR_CATEGORIES = ['vor_statement', 'vor']
const CHILD = fileURLToPath(new URL('./bidParseChild.js', import.meta.url))
const isNotFound = (e) => e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404
// Нет функции, таблицы или схемы — миграция не применена. Прочие ошибки базы так не толкуются.
const isNotApplied = (e) => e?.code === '42P01' || e?.code === '42883' || e?.code === '3F000'

// Очередь: сначала файлы, ни разу не разобранные (новая публикация, новый файл), затем файлы открытых тендеров, затем прежний
// порядок (по сроку тендера). Иначе после смены BID_PARSER_VERSION новый файл ждал бы за перечитыванием всей базы: прошедшие
// тендеры шли первыми, по 40 файлов за такт в 10 минут.
// prev_status — прежний статус разбора файла (null — ни разу не разбирался); due_total — сколько файлов ждут разбора всего, до limit
// (оконная функция считается до limit, лишнего запроса нет): после смены версии видно, сколько осталось перечитать.
// Файл с рабочим разбором, который не удалось перечитать (status 'ok', error 'stale:…', версия прежняя), берётся снова только
// после паузы $4 секунд от parsed_at — иначе сбойный файл занимал бы место в каждом проходе.
const DUE_SQL = `
select d.id, d.owner_id as tender_id, d.s3_key, f.status as prev_status, f.source_version as prev_version, f.parsed_at::text as prev_at, count(*) over () as due_total
from public.s3_documents d
join public.tenders t on t.id = d.owner_id and t.deleted_at is null
left join osp_private.bid_vor_files f on f.s3_document_id = d.id
where d.owner_type = 'tender' and d.doc_category = any($1::text[])
  and d.file_name ~* '\\.(xlsx|xlsm|xls)$'
  and (f.s3_document_id is null
       or (f.source_version <> $2
           and (not (f.status = 'ok' and coalesce(f.error, '') like 'stale:%')
                or f.parsed_at < now() - make_interval(secs => $4::double precision))))
  and (public.bid_tender_open(t.id)
       or exists (select 1 from public.tender_bid_requests r where r.tender_id = t.id)
       or exists (select 1 from public.tender_bid_rates b where b.tender_id = t.id))
order by (f.s3_document_id is null) desc, public.bid_tender_open(t.id) desc, t.tender_end_date nulls last, d.id
limit $3`

// Только то, что нужно для расценки: лишнее из разбора в базу не идёт.
export function positionsPayload(result, { maxPositions = BID_POSITIONS_DEFAULTS.maxPositions, maxStructureRows = BID_POSITIONS_DEFAULTS.maxStructureRows } = {}) {
  const positions = [...(result.materials || []), ...(result.works || [])]
    .map(({ kind, key, itemKey, unitKey, name, unit, volume, rows }) => ({ kind, key, itemKey, unitKey, name, unit, volume, rows }))
  const structure = (result.structure || [])
    .map(({ type, num, code, name, unit, volume, sectionLevel, factor, workType, note }) => ({
      type, num, code, name, unit, volume,
      ...(type === 'section' && validSectionLevel(sectionLevel) ? { sectionLevel } : {}),
      // «Коэф. расхода», «Тип» и «Примечание» отдела — только для показа строк работ и материалов и только непустые.
      ...(type === 'work' || type === 'material' ? {
        ...(Number.isFinite(factor) ? { factor } : {}),
        ...(workType ? { workType } : {}),
        ...(note ? { note } : {}),
      } : {}),
    }))
  if (positions.length > maxPositions || structure.length > maxStructureRows) return { error: 'too_many' }
  // Примечания к ВОР лежат в том же списке, что и условия, после отметки (shared/bidNotes.js).
  return { positions, structure, conditions: packConditions(result.conditions, result.notes) }
}

export function createBidPositions({ db, s3, bucket, log = console, parse = parseInChild, options = {} }) {
  const o = { ...BID_POSITIONS_DEFAULTS, ...options }
  let running = null
  let idle = false

  async function download(doc) {
    const signal = () => ({ abortSignal: AbortSignal.timeout(o.downloadTimeoutMs) })
    const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: doc.s3_key }), signal())
    if (Number(head.ContentLength) > o.maxFileBytes) return { error: 'too_large' }
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: doc.s3_key }), signal())
    return { bytes: await res.Body.transformToByteArray() }
  }

  // Сверка после скачивания под блокировкой. Просроченный проход не трогает новый ok.
  const writeCurrent = (doc, fn) => db.write(null, async (tx) => {
    const current = await tx.query(`select id from public.s3_documents where id=$1 and owner_id=$2
      and s3_key=$3 and owner_type='tender' and doc_category=any($4::text[]) for update`,
    [doc.id, doc.tender_id, doc.s3_key, VOR_CATEGORIES])
    if (!current.rowCount) return 'retry'
    const prior = (await tx.query(`select positions, status, source_version, parsed_at::text as at from osp_private.bid_vor_files
      where s3_document_id=$1 for update`, [doc.id])).rows[0]
    if ((prior?.source_version ?? null) !== doc.prev_version || (prior?.at ?? null) !== doc.prev_at) return 'retry'
    return fn(tx, prior)
  }, { statementTimeoutMs: 60_000 })

  const markStale = async (tx, doc, error) => {
    await tx.query('update osp_private.bid_vor_files set parsed_at = now(), error = $2 where s3_document_id = $1',
      [doc.id, `stale:${error}`])
    return 'kept'
  }

  const save = (doc, { status, error = null, positions = [], structure = [], conditions = [] }) => writeCurrent(doc, async (tx, prior) => {
    if (doc.prev_status === 'ok' && TRUSTED_PARSER_VERSIONS.includes(doc.prev_version)
        && !sameBidPositions(prior.positions, positions)) return markStale(tx, doc, 'projection')
    // Перечитывание доверенного разбора не меняет его время: по parsed_at видно, был ли он готов до закрытия приёма
    // (отметка «устарело» у подтверждённого КП, bid_kp_stale).
    const parsedAt = prior?.status === 'ok' && TRUSTED_PARSER_VERSIONS.includes(prior.source_version) ? prior.at : null
    await tx.query(`
    insert into osp_private.bid_vor_files (s3_document_id, tender_id, source_version, status, error, positions, structure, conditions, parsed_at)
      values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, coalesce($9::timestamptz, now()))
    on conflict (s3_document_id) do update set tender_id = excluded.tender_id, source_version = excluded.source_version, status = excluded.status,
      error = excluded.error, positions = excluded.positions, structure = excluded.structure, conditions = excluded.conditions, parsed_at = excluded.parsed_at`,
    [doc.id, doc.tender_id, BID_PARSER_VERSION, status, error, JSON.stringify(positions), JSON.stringify(structure), JSON.stringify(conditions),
      parsedAt])
    return status === 'ok' ? 'ok' : 'failed'
  })

  // У файла уже есть рабочий разбор (status 'ok'), а перечитать его после смены версии не вышло (таймаут, нехватка памяти, файл
  // стал слишком большим, объекта нет в хранилище…): позиции действующей расценки не затираем — они могут быть единственной копией
  // (404 даёт и ошибка настройки бакета). Версию НЕ меняем — файл остаётся «к перечитыванию», исправление, ради которого поднята
  // версия, до него дойдёт; пишем время попытки и причину: error = 'stale:<причина>' при прежних status 'ok', позициях, структуре и
  // условиях. Повтор — после паузы staleRetryMs (DUE_SQL). Успешный повтор пишет обычный ok с error = null и новой версией.
  // Подрядчику error при status 'ok' не показывается: bid_positions отдаёт его, но кабинет читает error только у не-ok строк.
  // Нет прежнего ok (не разбирался или была ошибка) — пишется ошибка, как раньше. До смены версии файлы с ok в хранилище не
  // перепроверялись, так что «missing» у прежнего ok — новый случай массового перечитывания.
  async function fail(doc, error) {
    if (doc.prev_status === 'ok') {
      log.warn({ doc: doc.id, error }, 'bid positions: файл не перечитан, повтор после паузы')
      return writeCurrent(doc, (tx) => markStale(tx, doc, error))
    }
    return save(doc, { status: 'error', error })
  }

  async function processFile(doc) {
    let got
    try {
      got = await download(doc)
    } catch (err) {
      if (isNotFound(err)) got = { error: 'missing' }
      else throw err // связь с хранилищем — следующий проход
    }
    if (got.error) return fail(doc, got.error)
    const parsed = await parse(got.bytes, null, { timeoutMs: o.parseTimeoutMs, heapMb: o.parseHeapMb, childFile: CHILD })
    if (parsed?.error) return fail(doc, String(parsed.error).slice(0, 40))
    const payload = positionsPayload(parsed, o)
    if (payload.error) return fail(doc, payload.error)
    return save(doc, { status: 'ok', ...payload })
  }

  async function versionKnown() {
    try {
      return await db.read(null, async (tx) =>
        (await tx.query('select osp_private.bid_parser_known($1) as known', [BID_PARSER_VERSION])).rows[0]?.known === true)
    } catch (err) {
      if (isNotApplied(err)) return false
      throw err
    }
  }

  const nothing = () => ({ ok: 0, failed: 0, retry: 0, kept: 0, due: 0 })

  async function runPass() {
    if (!await versionKnown()) {
      if (!idle) log.warn({ version: BID_PARSER_VERSION }, `bid positions: база не знает версию разбора ${BID_PARSER_VERSION} (миграция 20270420 не применена)`)
      idle = true
      return nothing()
    }
    let due
    try {
      due = await db.read(null, async (tx) => (await tx.query(DUE_SQL, [VOR_CATEGORIES, BID_PARSER_VERSION, o.maxFilesPerRun, o.staleRetryMs / 1000])).rows)
    } catch (err) {
      if (isNotApplied(err)) {
        if (!idle) log.warn({ code: err.code }, 'bid positions: миграция 20261204 не применена')
        idle = true
        return nothing()
      }
      throw err
    }
    idle = false
    // due — сколько файлов ждало разбора на начало прохода (до предела maxFilesPerRun); kept — прежний разбор оставлен при сбое.
    const stats = { ok: 0, failed: 0, retry: 0, kept: 0, due: Number(due[0]?.due_total ?? 0) }
    const deadline = Date.now() + o.maxRunMs
    for (const doc of due) {
      if (Date.now() > deadline) break
      try {
        stats[await processFile(doc)] += 1
      } catch (err) {
        stats.retry += 1
        log.warn({ name: err?.name, code: err?.code }, 'bid positions: файл — в следующий проход')
      }
    }
    return stats
  }

  function runOnce() {
    running ??= runPass().finally(() => { running = null })
    return running
  }

  function start({ isReadOnly = () => false } = {}) {
    const tick = () => {
      if (isReadOnly()) return
      runOnce().then((s) => { if (s.ok || s.failed || s.kept || s.retry || s.due) log.info(s, 'bid positions') })
        .catch((err) => log.warn({ code: err?.code, msg: String(err?.message || err).slice(0, 120) }, 'bid positions'))
    }
    const first = setTimeout(tick, o.firstDelayMs)
    const timer = setInterval(tick, o.intervalMs)
    first.unref?.()
    timer.unref?.()
    return async () => {
      clearTimeout(first)
      clearInterval(timer)
      await running?.catch(() => {})
    }
  }

  return { runOnce, start }
}
