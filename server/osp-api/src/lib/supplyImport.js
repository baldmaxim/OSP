// Позиции ВОР для расценки снабжением — заранее, на сервере (миграция 20261024_supply_import_state).
//
//   const job = createSupplyImport({ db, s3, bucket, log })
//   const stop = job.start({ isReadOnly })   // такт: первый через 90 с, далее каждые 10 минут, если база менялась
//   await job.runIfChanged()                  // то, что делает такт: без изменений в базе прохода нет
//   await job.runOnce()                       // один проход всегда (тесты, ручной запуск)
//
// Раньше позиции разбирал только браузер — когда расценку открывали снабжение или тендерный отдел, — и в
// реестре «Тендеры на материалы» у тендера, которого ещё не открывали, вместо «Расценка: N из M» стояло
// «открыть». Теперь служба проходит по всем основным тендерам, у которых есть тендер на материалы, и делает то же,
// что автозагрузка страницы (одним кодом — shared/, копии src/utils): файлы ВОР из «ВОРов и РД» (лист
// «Материалы», иначе сам лист ВОР по колонке «КОД»), если ни один не дал позиций — вкладка «ВОР» карточки;
// пустые устаревшие списки убираются, цены не трогаются никогда. Итог по тендеру — tender_supply_import_state:
// ok | no_vor (ВОР нет) | issues (файл не разобрался — причины) | locked (тендер на материалы завершён) |
// pending (не успели за проход). По нему реестр показывает статус без открытия расценки, а страница не скачивает
// файл, про который служба уже знает, что он не разбирается.
//
// Бережно к серверу: разбор — в отдельном процессе (supplyParseChild.js: свой потолок памяти, низкий приоритет,
// таймаут), за проход — не больше maxFilesPerRun файлов и maxRunMs времени, файл больше maxFileBytes не
// скачивается (его разберёт браузер). Повторно файл разбирается, только если сменилась его версия или версия
// разбора; вкладка «ВОР» читается, только если сменилась её подпись. Запись — служебная операция (osp:internal)
// с проверкой версии строки: одновременная загрузка в браузере не перетирается.
import { fork } from 'node:child_process'
import { withWorkbookResource } from './workbookResource.js'
import { fileURLToPath } from 'node:url'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { estimateVersion, fileVersion, planCleanup, planFileImports, planTabImports, shadowedTabNames, planShadowRecovery, vorFilesForImport } from '../shared/supplyAutoImport.js'
import { positionsFromEstimate } from '../shared/vorMaterials.js'
import { VOR_PARSER_VERSION, isWorkbookFileName } from '../shared/vorFiles.js'

export const SUPPLY_IMPORT_DEFAULTS = {
  intervalMs: 10 * 60_000,
  firstDelayMs: 90_000,
  maxFilesPerRun: 40,
  maxRunMs: 6 * 60_000,
  maxFileBytes: 25 * 1024 * 1024,
  parseTimeoutMs: 120_000,
  parseHeapMb: 192,
  downloadTimeoutMs: 60_000,
  // Страховка: в тихой базе проход всё равно раз в 6 часов (такт пропускается, только если счётчики записей не менялись).
  maxQuietMs: 6 * 60 * 60_000,
}
// Категории файлов ВОР в «ВОРах и РД» (src/services/tenderVorRd.js).
export const VOR_CATEGORIES = ['vor_statement', 'vor']
// Причины из самого файла — как FILE_PROBLEMS страницы: до новой версии файла (или разбора) не повторяются, и
// страница такой файл не скачивает. Слишком большой, долгий или не влезший в память файл служба тоже не берёт
// снова до новой версии, но страница его разбирает сама (у браузера своя память). Файла нет в хранилище — тоже до
// новой версии: иначе такие файлы каждый проход съедали бы его предел и не пускали остальные. Сбой связи с
// хранилищем и записи — повтор в следующий проход.
export const FILE_PROBLEMS = new Set(['no_sheet', 'no_header', 'empty', 'broken', 'no_material_codes'])
const STICKY = new Set([...FILE_PROBLEMS, 'too_large', 'timeout', 'memory', 'missing', 'too_many'])
// Предел списка позиций в базе (tender_supply_sources.positions, миграция 20261020).
export const MAX_POSITIONS = 20000
const isNotFound = (e) => e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404

const CHILD = fileURLToPath(new URL('./supplyParseChild.js', import.meta.url))

// Разборщики снабжения и кабинета подрядчика, а также формирование выпуска
// используют общую очередь памяти. Таймер разбора начинается с запуска
// дочернего процесса; его старые пределы и результат не меняются.
export function parseInChild(bytes, saved, options = {}) {
  return withWorkbookResource(() => parseInChildNow(bytes, saved, options))
}

function parseInChildNow(bytes, saved, { timeoutMs = SUPPLY_IMPORT_DEFAULTS.parseTimeoutMs, heapMb = SUPPLY_IMPORT_DEFAULTS.parseHeapMb, childFile = CHILD } = {}) {
  return new Promise((resolve) => {
    const child = fork(childFile, [], {
      execArgv: [`--max-old-space-size=${heapMb}`],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let result = null
    let stderr = ''
    const finish = (out) => {
      if (result) return
      result = out
      clearTimeout(timer)
      child.kill('SIGKILL')
      // Ответ IPC/таймер не означает, что процесс уже освободил RSS.
      // Очередь освобождаем только после close, в том числе при ошибке spawn.

    }
    const timer = setTimeout(() => finish({ error: 'timeout', message: `разбор дольше ${Math.round(timeoutMs / 1000)} с` }), timeoutMs)
    child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d })
    child.once('message', (out) => finish(out && typeof out === 'object' ? out : { error: 'parser', message: 'пустой ответ разбора' }))
    child.once('error', (e) => finish({ error: 'parser', message: String(e?.message || e).slice(0, 200) }))
    // SIGKILL не от нас — система сняла разборщик по памяти контейнера.
    child.once('exit', (code, signal) => finish(signal === 'SIGKILL' || /heap|out of memory/i.test(stderr)
      ? { error: 'memory', message: 'не хватило памяти на разбор' }
      : { error: 'parser', message: `разборщик завершился (${code ?? signal})` }))
    child.once('close', () => {
      clearTimeout(timer)
      resolve(result || { error: 'parser', message: 'разборщик завершился без ответа' })
    })
    try {
      child.send({ bytes, saved: saved || null })
    } catch (e) {
      finish({ error: 'parser', message: String(e?.message || e).slice(0, 200) })
    }
  })
}

// ── Запросы ─────────────────────────────────────────────────────────────────────────────────────────────
// У списка из файла есть позиция без объёма (позиции со списком единиц — units — не в счёт: объёмы у них внутри). Позиции
// сами службе не нужны — только признак (supplyAutoImport.needsVolumeRecalc).
const VOLUME_GAPS = `(s.source = 'vor_file' and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(s.positions) = 'array'
  then s.positions else '[]'::jsonb end) e where jsonb_typeof(e->'volume') is distinct from 'number' and not (e ? 'units')))`

// Основные тендеры с тендером на материалы (у тендера на материалы без основного — он сам): файлы ВОР, списки
// позиций, прежнее состояние, закрыт ли. Всё — json из базы: время в том же виде, что отдаёт PostgREST
// странице, иначе версии файлов (file:<id>:<время>) у службы и страницы не совпали бы.
const CANDIDATES_SQL = (mapped = false) => `
with mains as (
  select distinct coalesce(m.parent_tender_id, m.id) as id
  from public.tenders m
  where m.tender_type = 'materials' and m.deleted_at is null
)
select json_build_object(
  'id', t.id,
  'locked', public.supply_rates_locked(t.id),
  'files', (select coalesce(json_agg(json_build_object('id', d.id, 'file_name', d.file_name, 's3_key', d.s3_key, 'created_at', d.created_at,
                'version_group_id', to_jsonb(d)->'version_group_id'${mapped ? ", 'estimate_name_hint', m.estimate_name, 'bound_source_id_hint', m.bound_source_id, 'binding_conflict', m.binding_conflict" : ""})), '[]'::json)
            from public.s3_documents d${mapped ? " left join osp_private.estimat_supply_file_mapping m on m.document_id=d.id and m.tender_id=t.id" : ""}
            where d.owner_type = 'tender' and d.owner_id = t.id and d.doc_category = any($1::text[])),
  'sources', (select coalesce(json_agg(json_build_object('id', s.id, 'estimate_name', s.estimate_name, 'source', s.source,
                's3_document_id', s.s3_document_id, 'file_name', s.file_name, 'source_version', s.source_version,
                'row_version', s.row_version, 'column_map', s.column_map, 'positions_count', s.positions_count,
                'prior_document_ids', to_jsonb(s)->'prior_document_ids', 'volume_gaps', ${VOLUME_GAPS})), '[]'::json)
              from public.tender_supply_sources s where s.tender_id = t.id),
  'state', (select to_json(st) from public.tender_supply_import_state st where st.tender_id = t.id)
) as tender
from mains join public.tenders t on t.id = mains.id and t.deleted_at is null`

// Только текущий состав: JSON-доступ к отметке сохраняет совместимость с базой до Э1 (нет столбца — NULL).
// Подпись вкладки «ВОР» по ВОР — как estimateSignatures страницы (число строк и время последней загрузки). Одним запросом
// на все тендеры прохода: раньше на каждый шла своя транзакция — ~260 раз по четыре обмена с базой каждые 10 минут.
const SIGNATURES_SQL = `
select x.tender_id, json_build_object('name', x.name, 'count', x.n, 'latest', x.latest) as sig
from (select i.tender_id, coalesce(nullif(i.estimate_name, ''), 'Основная смета') as name, count(*)::int as n, max(i.created_at) as latest
      from public.tender_estimate_items i where i.tender_id = any($1::uuid[])
        and to_jsonb(i)->>'superseded_at' is null group by 1, 2) x
order by x.tender_id, x.name`

// Менялось ли то, что читает проход: счётчики записей таблиц (чтение каталога, к самим таблицам не обращается).
const WATCHED_TABLES = ['tenders', 's3_documents', 'tender_supply_sources', 'tender_estimate_items', 'tender_vor_supply_rates']
const ACTIVITY_SQL = `
select coalesce(string_agg(relid::text || ':' || n_tup_ins || ':' || n_tup_upd || ':' || n_tup_del, ',' order by relid), '') as signature
from pg_catalog.pg_stat_user_tables where (schemaname = 'public' and relname = any($1::text[]))
  or (schemaname = 'osp_private' and relname in ('tender_vor_slots','estimat_supply_doc_lineage','estimat_supply_source_lineage'))`

const ITEMS_SQL = `
select coalesce(json_agg(json_build_object('estimate_name', i.estimate_name, 'code', i.code, 'cost_name', i.cost_name, 'unit', i.unit,
         'material_consumption', i.material_consumption, 'is_section', i.is_section) order by i.id), '[]'::json) as items
from public.tender_estimate_items i where i.tender_id = $1 and to_jsonb(i)->>'superseded_at' is null`

// Прежние файлы ВОР (миграция 20261029) — через to_jsonb: до миграции колонки нет, и запрос не падает (null). volume_gaps — у списка из
// файла есть позиции без объёма (supplyAutoImport.needsVolumeRecalc: разобран до расчёта формул — перечитать один раз).
const SOURCE_COLUMNS = `id, estimate_name, source, s3_document_id, file_name, source_version, row_version, column_map, positions_count,
  to_jsonb(s)->'prior_document_ids' as prior_document_ids, ${VOLUME_GAPS} as volume_gaps`

// Подпись файлов и вкладки — признак «с прошлого прохода ничего не менялось».
const filesSignature = (files) => files.map(f => fileVersion(f) + (f.estimate_name_hint ? ':mapped:' + JSON.stringify([f.estimate_name_hint,f.bound_source_id_hint??null,!!f.binding_conflict]) : '')).sort().join(',')
const tabSignature = (sigs) => sigs.map((s) => `${s.name}=${estimateVersion(s)}`).join('|')

export function createSupplyImport({ db, s3, bucket, log = console, parse = parseInChild, options = {} }) {
  const o = { ...SUPPLY_IMPORT_DEFAULTS, ...options }
  let running = false

  async function download(doc) {
    const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: doc.s3_key }), { abortSignal: AbortSignal.timeout(o.downloadTimeoutMs) })
    if (Number(head.ContentLength) > o.maxFileBytes) {
      return { error: 'too_large', message: `файл ${Math.round(Number(head.ContentLength) / 1048576)} МБ — больше ${Math.round(o.maxFileBytes / 1048576)} МБ, его разберёт страница расценки` }
    }
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: doc.s3_key }), { abortSignal: AbortSignal.timeout(o.downloadTimeoutMs) })
    return { bytes: await res.Body.transformToByteArray() }
  }

  // Новый список позиций — вставка (уже есть — загрузил другой), прежний — по версии строки (изменили — пропуск).
  async function saveSource(tenderId, { existing, name, source, doc, sheetName, columnMap, version, positions }) {
    return db.write(null, async (tx) => {
      const values = [source, doc?.id || null, doc?.file_name || null, sheetName || null,
        columnMap ? JSON.stringify(columnMap) : null, version, JSON.stringify(positions)]
      if (existing) {
        const { rows } = await tx.query(`update public.tender_supply_sources s
            set source = $1, s3_document_id = $2, file_name = $3, sheet_name = $4, column_map = $5::jsonb,
                source_version = $6, positions = $7::jsonb
          where id = $8 and row_version = $9 returning ${SOURCE_COLUMNS}`, [...values, existing.id, existing.row_version])
        return rows[0] || null
      }
      const { rows } = await tx.query(`insert into public.tender_supply_sources as s
          (source, s3_document_id, file_name, sheet_name, column_map, source_version, positions, tender_id, estimate_name)
          values ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9)
          on conflict (tender_id, estimate_name) do nothing returning ${SOURCE_COLUMNS}`, [...values, tenderId, name])
      return rows[0] || null
    }, { statementTimeoutMs: 60_000 })
  }

  async function reloadSources(tenderId) {
    return db.read(null, async (tx) => (await tx.query(`select ${SOURCE_COLUMNS} from public.tender_supply_sources s where tender_id = $1`, [tenderId])).rows)
  }

  async function saveState(tenderId, prev, next) {
    const same = prev && prev.status === next.status && prev.files_sig === next.files_sig && prev.tab_sig === next.tab_sig
      && prev.parser_version === next.parser_version && prev.positions_count === next.positions_count
      && JSON.stringify(prev.issues || []) === JSON.stringify(next.issues)
    if (same) return false
    await db.write(null, (tx) => tx.query(`insert into public.tender_supply_import_state
        (tender_id, status, files_sig, tab_sig, parser_version, issues, positions_count, checked_at)
        values ($1, $2, $3, $4, $5, $6::jsonb, $7, now())
        on conflict (tender_id) do update set status = excluded.status, files_sig = excluded.files_sig, tab_sig = excluded.tab_sig,
          parser_version = excluded.parser_version, issues = excluded.issues, positions_count = excluded.positions_count,
          checked_at = excluded.checked_at`,
    [tenderId, next.status, next.files_sig, next.tab_sig, next.parser_version, JSON.stringify(next.issues), next.positions_count]))
    return true
  }

  // Только книги Excel и из версий файла — текущая (с id прежних: позиции встают на место прежней версии, utils/docVersions.js).
  const workbookFiles = (t) => vorFilesForImport((t.files || []).filter((f) => isWorkbookFileName(f.file_name)))
  const knownFileIssue = (t, doc) => (Array.isArray(t.state?.issues) ? t.state.issues : [])
    .find((i) => i.doc_id === doc.id && i.version === fileVersion(doc) && i.parser === VOR_PARSER_VERSION && STICKY.has(i.kind))
  // Подпись вкладки «ВОР» нужна, если позиции могут прийти из неё или файлам нужны имена ВОР карточки.
  const needsSignatures = (t) => {
    if (t.locked) return false
    const sources = t.sources || []
    if (sources.some((s) => s.source === 'vor_tab') || !sources.some((s) => s.source === 'vor_file')) return true
    return planFileImports(workbookFiles(t), sources, []).jobs.some((j) => !knownFileIssue(t, j.doc))
  }

  async function loadSignatures(list) {
    const ids = list.filter(needsSignatures).map((t) => t.id)
    const byTender = new Map(ids.map(id => [id, []]))
    if (!ids.length) return byTender
    const rows = await db.read(null, async (tx) => (await tx.query(SIGNATURES_SQL, [ids])).rows, { statementTimeoutMs: 60_000 })
    for (const row of rows) {
      if (!byTender.has(row.tender_id)) byTender.set(row.tender_id, [])
      byTender.get(row.tender_id).push(row.sig)
    }
    return byTender
  }

  // Один тендер. budget — сколько файлов ещё можно разобрать и до какого времени.
  async function processTender(t, budget, stats, signatures) {
    const prev = t.state
    const files = workbookFiles(t)
    const filesSig = filesSignature(files)
    if (t.locked) {
      // Завершён: списки позиций не меняются (их не пустит и база). Статус «N из M» — по прежним спискам.
      const count = (t.sources || []).reduce((n, s) => n + (s.positions_count || 0), 0)
      if (await saveState(t.id, prev, { status: count > 0 ? 'ok' : 'locked', files_sig: prev?.files_sig ?? null, tab_sig: prev?.tab_sig ?? null,
        parser_version: prev?.parser_version ?? 0, issues: prev?.issues || [], positions_count: count })) stats.states += 1
      return
    }
    let sources = t.sources || []
    const fileIssueFor = (doc) => knownFileIssue(t, doc)
    const sigs = signatures.get(t.id) ?? null
    const cardNames = sigs ? sigs.map((s) => s.name) : []
    const tabSig = sigs ? tabSignature(sigs) : (prev?.tab_sig ?? null)

    const issues = []
    let pending = false
    let changed = false
    // Новые и заменённые файлы, затем загруженные до расчёта формул и оставшиеся без объёмов (один раз).
    const planned = planFileImports(files, sources, cardNames)
    for (const conflict of planned.conflicts) {
      issues.push({doc_id:conflict.doc.id,file_name:conflict.doc.file_name,version:fileVersion(conflict.doc),
        parser:VOR_PARSER_VERSION,kind:'mapping_conflict',name:conflict.name,message:conflict.message})
      stats.failed += 1
    }
    for (const job of [...planned.jobs, ...planned.recalc]) {
      const known = fileIssueFor(job.doc)
      if (known) { issues.push(known); continue }
      if (budget.files <= 0 || Date.now() > budget.until) { pending = true; continue }
      budget.files -= 1
      const base = { doc_id: job.doc.id, file_name: job.doc.file_name, version: fileVersion(job.doc), parser: VOR_PARSER_VERSION }
      let got
      try {
        got = await download(job.doc)
      } catch (e) {
        issues.push(isNotFound(e)
          ? { ...base, kind: 'missing', message: 'файла нет в хранилище' }
          : { ...base, kind: 'download', message: String(e?.name === 'TimeoutError' ? 'хранилище не ответило вовремя' : e?.message || e).slice(0, 200) })
        stats.failed += 1
        continue
      }
      if (got.error) { issues.push({ ...base, kind: got.error, message: got.message }); stats.failed += 1; continue }
      const parsed = await parse(got.bytes, job.existing?.column_map || null, { timeoutMs: o.parseTimeoutMs, heapMb: o.parseHeapMb })
      if (parsed.error) {
        issues.push({ ...base, kind: parsed.error, message: parsed.message || null, sheetNames: parsed.sheetNames || null,
          sheetName: parsed.sheetName || null, codeTried: !!parsed.codeTried })
        stats.failed += 1
        continue
      }
      if (parsed.positions.length > MAX_POSITIONS) {
        issues.push({ ...base, kind: 'too_many', message: `${parsed.positions.length} позиций — больше ${MAX_POSITIONS}` })
        stats.failed += 1
        continue
      }
      try {
        const row = await saveSource(t.id, { existing: job.existing, name: job.name, source: 'vor_file', doc: job.doc,
          sheetName: parsed.sheetName, columnMap: parsed.map, version: fileVersion(job.doc), positions: parsed.positions })
        changed = true
        if (row) stats.imported += 1
      } catch (e) {
        issues.push({ ...base, kind: 'save', message: String(e?.message || e).slice(0, 200) })
        stats.failed += 1
      }
    }
    if (changed) { sources = await reloadSources(t.id); changed = false }

    // Файлов с позициями нет — вкладка «ВОР» карточки; строки читаются, только если её подпись сменилась.
    const hasFileSource = sources.some((s) => s.source === 'vor_file')
    if (sigs) {
      const signatures = new Map(sigs.map((s) => [s.name, s]))
      // Не полагаемся только на подпись прошлого прохода: список мог остаться от
      // удалённого ВОР (включая последний), даже если tab_sig уже пуст.
      let shadowNames = shadowedTabNames(files, sources)
      const recovery=planShadowRecovery(sources,signatures,shadowNames)
      for (const conflict of recovery.conflicts) issues.push({kind:'mapping_conflict',name:conflict.name,message:conflict.message})
      for (const job of recovery.jobs) {
        // Только объём прежнего orphan H, строго CAS и та же версия.
        // Нет переименования, переноса цен, удаления списка или истории.
        const res=await db.write(null,tx=>tx.query(`update public.tender_supply_sources set positions='[]'::jsonb
          where id=$1 and tender_id=$2 and row_version=$3 and source='vor_file' and s3_document_id is null
            and source_version=$4`,[job.existing.id,t.id,job.existing.row_version,job.existing.source_version]))
        if(res.rowCount)stats.imported+=1
        else pending=true
      }
      if(recovery.jobs.length) {
        sources=await reloadSources(t.id)
        shadowNames=shadowedTabNames(files,sources)
      }
      const stale = sources.some(s => s.source === 'vor_tab' && !shadowNames.has(s.estimate_name) && s.source_version !==
        estimateVersion(signatures.get(s.estimate_name) || { count: 0 }))
      const needsItems = stale || (!hasFileSource && (tabSig !== prev?.tab_sig || prev?.parser_version !== VOR_PARSER_VERSION))
      const items = needsItems && sigs.length
        ? await db.read(null, async (tx) => (await tx.query(ITEMS_SQL, [t.id])).rows[0].items, { statementTimeoutMs: 60_000 }) : []
      const docs = positionsFromEstimate(items)
      for (const job of planTabImports(sources, docs, signatures, shadowNames)) {
        try {
          await saveSource(t.id, { existing: job.existing, name: job.name, source: 'vor_tab', doc: null, version: job.version, positions: job.positions })
          changed = true
          stats.imported += 1
        } catch (e) {
          issues.push({ kind: 'save', name: job.name, message: String(e?.message || e).slice(0, 200) })
        }
      }
    }
    if (changed) { sources = await reloadSources(t.id); changed = false }

    // Пустые устаревшие списки (из вкладки, когда появились файлы; от удалённого файла) — если цен у них нет.
    const hasFiles = sources.some((s) => s.source === 'vor_file' && s.s3_document_id)
    if (sources.some((s) => (s.source === 'vor_tab' && hasFiles) || (s.source === 'vor_file' && !s.s3_document_id))) {
      const priced = await db.read(null, async (tx) => (await tx.query(
        'select distinct estimate_name from public.tender_vor_supply_rates where tender_id = $1', [t.id])).rows)
      for (const s of planCleanup(sources, priced)) {
        await db.write(null, (tx) => tx.query('delete from public.tender_supply_sources where id = $1 and row_version = $2', [s.id, s.row_version]))
          .then(() => { changed = true }, () => {})
      }
      if (changed) sources = await reloadSources(t.id)
    }

    // Позиций нет и причин нет — ни файл, ни вкладка «ВОР» материалов не дали (или их нет вовсе).
    const positions = sources.reduce((n, s) => n + (s.positions_count || 0), 0)
    const status = positions > 0 ? 'ok' : issues.length ? 'issues' : pending ? 'pending' : 'no_vor'
    // Не успели за проход или сбой связи и записи — следующий такт должен прийти, даже если в базе тихо.
    if (pending || issues.some((i) => !STICKY.has(i.kind))) stats.retry += 1
    if (await saveState(t.id, prev, { status, files_sig: filesSig, tab_sig: tabSig, parser_version: VOR_PARSER_VERSION, issues, positions_count: positions })) {
      stats.states += 1
    }
  }

  async function runOnce() {
    if (running) return { skipped: 'busy' }
    running = true
    const stats = { tenders: 0, imported: 0, failed: 0, states: 0, errors: 0, retry: 0 }
    try {
      const list = await db.read(null, async (tx) => {
        // Старые базы действительно не имеют view — прежний путь. Если view
        // есть, любой сбой чтения прерывает проход, не угадываем имя файла.
        const mapped=(await tx.query("select to_regclass('osp_private.estimat_supply_file_mapping') is not null as ready")).rows[0]?.ready===true
        return (await tx.query(CANDIDATES_SQL(mapped), [VOR_CATEGORIES])).rows.map((r) => r.tender)
      }, { statementTimeoutMs: 60_000 })
      // Сначала тендеры без состояния (их ещё не смотрели) и без позиций, затем остальные.
      list.sort((a, b) => Number(!!a.state) - Number(!!b.state) || Number((a.sources || []).length > 0) - Number((b.sources || []).length > 0))
      const signatures = await loadSignatures(list)
      const budget = { files: o.maxFilesPerRun, until: Date.now() + o.maxRunMs }
      for (const t of list) {
        stats.tenders += 1
        try {
          await processTender(t, budget, stats, signatures)
        } catch (e) {
          stats.errors += 1
          log.warn?.({ tender: t.id, code: e?.code, msg: String(e?.message || e).slice(0, 160) }, 'supply import: tender')
        }
      }
      return stats
    } finally {
      running = false
    }
  }

  // Такт расписания: в базе с прошлого чистого прохода ничего не менялось — прохода нет (ночь, выходные). Подпись читается
  // до прохода: правка во время него сдвинет счётчики, и следующий такт пройдёт снова. Собственные записи прохода сдвигают
  // их тоже: за изменившимся проходом идёт ещё один, он уже ничего не пишет, и дальше тихо. Счётчики не прочитались, был
  // сбой или не всё успели — проходит как раньше; раз в maxQuietMs — в любом случае.
  let lastClean = null
  async function runIfChanged() {
    let signature = null
    try {
      signature = await db.read(null, async (tx) => (await tx.query(ACTIVITY_SQL, [WATCHED_TABLES])).rows[0]?.signature || null)
    } catch (e) {
      log.warn?.({ code: e?.code, msg: String(e?.message || e).slice(0, 160) }, 'supply import: activity')
    }
    if (signature && lastClean?.signature === signature && Date.now() - lastClean.at < o.maxQuietMs) return { skipped: 'unchanged' }
    const stats = await runOnce()
    if (stats.skipped) return stats
    lastClean = signature && !stats.errors && !stats.retry ? { signature, at: Date.now() } : null
    return stats
  }

  function start({ isReadOnly = () => false } = {}) {
    let interval = null
    const tick = () => {
      if (isReadOnly()) return
      runIfChanged()
        .then((s) => { if (s.imported || s.failed || s.errors) log.info?.(s, 'supply import') })
        .catch((e) => log.warn?.({ code: e?.code, msg: String(e?.message || e).slice(0, 160) }, 'supply import'))
    }
    const first = setTimeout(() => {
      tick()
      interval = setInterval(tick, o.intervalMs)
      interval.unref?.()
    }, o.firstDelayMs)
    first.unref?.()
    return () => { clearTimeout(first); if (interval) clearInterval(interval) }
  }

  return { runOnce, runIfChanged, start }
}
