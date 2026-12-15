// КОПИЯ src/utils/supplyAutoImport.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Автозагрузка позиций ВОР в расценку снабжением (без кнопки) и подстановка цены в одинаковые позиции.
// Только решения «что сделать» — без запросов; выполняет SupplyPricingPanel. Правило пользователя: сначала
// файлы ВОР из «ВОРов и РД» (лист «Материалы»), если ни один не дал позиций — вкладка «ВОР» карточки.
import { normName } from './supplyRateHelpers.js'
import { currentWithVersionIds } from './docVersions.js'

// Файлы ВОР для автозагрузки: только текущие версии (utils/docVersions.js), у каждой — id всех её версий (version_ids). Прежние
// версии позиций не дают и в «устаревшие файлы» не попадают: их место заняла новая. Файлы без группы — как прежде.
export const vorFilesForImport = (files) => currentWithVersionIds(files)

// Группа версий каждого файла (и прежних версий — по version_ids текущих): Map(id → version_group_id | null).
export function versionGroupIndex(files) {
  const m = new Map()
  for (const f of files || []) {
    for (const id of (Array.isArray(f.version_ids) && f.version_ids.length ? f.version_ids : [f.id])) m.set(id, f.version_group_id || null)
  }
  return m
}

const baseName = (fileName) => String(fileName || '').replace(/\.[^.]+$/, '').trim()
export const fileVersion = (doc) => `file:${doc.id}:${doc.created_at}`
// vor2 — позиции из вкладки «ВОР» отбираются по коду «мат» (isSupplyMaterial, 19.10): прежние списки (vor:…, с
// шапкой и анкетой ВОР) перечитываются один раз сами — цены не трогаются.
export const estimateVersion = (sig) => `vor2:${sig.count}:${sig.latest || ''}`

// Список из файла разобран до расчёта формул (в карте колонок нет calc), а у позиций нет объёма: в файле ВОР из Estimat объём —
// формула без сохранённого значения (18.11.2026, тендер № 772). Такой файл служба osp-api перечитывает один раз — уже с расчётом;
// после этого calc в карте есть, и без объёмов (объёма нет и в файле) список больше не трогается. volume_gaps — признак из её
// запроса (позиции она не читает), иначе — по самим позициям.
const FORMULAS_MARK = 1
export const needsVolumeRecalc = (s) => !!s && !(Number(s.column_map?.calc) >= FORMULAS_MARK)
  && (s.volume_gaps ?? (s.positions || []).some((p) => p?.volume == null && !p?.units?.length)) === true

// Имя ВОР для файла: прежняя привязка этого файла → привязка другой его версии в «ВОРах и РД» (version_ids — текущая версия и
// прежние, utils/docVersions.js, миграция 20270307: новая версия ВОР встаёт на место прежней, цены переходят по наименованию,
// прежний файл триггер базы кладёт в prior_document_ids) → отметка снабжения «прежняя версия» (prior_document_ids, миграция
// 20261029) → ВОР карточки с тем же именем (без учёта регистра и пробелов) → прежний список с тем же именем файла → имя файла
// без расширения. Прежняя версия ВОР, которую заменили файлом с другим именем, так не заводит отдельный ВОР: её ВОР уже занят
// новым файлом, и она отмечается как устаревшая.
// Связь версий, заданная в «ВОРах и РД», главнее отметки снабжения: файл в группе версий (version_group_id) отметка делает прежней
// версией только того списка, чей текущий файл в той же группе или неизвестен (удалён, не загружен). Файл, который сделали
// самостоятельным, так не остаётся «прежней версией» чужого ВОР. groupOf — Map(id файла → группа) по всем файлам (versionGroupIndex).
function fileIds(doc) {
  return Array.isArray(doc.version_ids) && doc.version_ids.length ? doc.version_ids : [doc.id]
}
export const fileEstimateHint = (doc) => typeof doc?.estimate_name_hint === 'string' && doc.estimate_name_hint
  ? doc.estimate_name_hint : null

function boundSourcesForFile(doc, sources, groupOf) {
  const ids = fileIds(doc)
  const group = doc.version_group_id || null
  const priorHere = (s) => {
    if (!Array.isArray(s.prior_document_ids) || !ids.some((id) => s.prior_document_ids.includes(id))) return false
    if (!group || !s.s3_document_id || !groupOf.has(s.s3_document_id)) return true
    return groupOf.get(s.s3_document_id) === group
  }
  // Прежний приоритет: текущий файл, другие версии, известная прежняя
  // версия. Для mapped линии неоднозначность не разрешаем угадыванием.
  return [...new Set([
    ...sources.filter((s) => s.s3_document_id === doc.id),
    ...sources.filter((s) => s.s3_document_id && ids.includes(s.s3_document_id)),
    ...sources.filter(priorHere),
  ])]
}

function targetForFile(doc, sources, cardDocNames, groupOf) {
  const hint = fileEstimateHint(doc)
  // Для mapped линии prior ids — не доказательство: после явной
  // отвязки/переноса они могут остаться. Сохранённый сервером id
  // переживает даже удаление всех обычных файлов. Свежее фактическое
  // соответствие тоже допустимо (первый import после чтения mapping).
  if (hint) {
    if(doc.binding_conflict)return {name:null,conflict:'У линии файла несколько списков расценки'}
    const ids=fileIds(doc)
    const current=sources.filter(s=>s.source==='vor_file'&&s.s3_document_id&&ids.includes(s.s3_document_id))
    const proof=doc.bound_source_id_hint
    if(proof) {
      const bound=sources.find(s=>s.id===proof)
      if(!bound||bound.source!=='vor_file'||(bound.s3_document_id&&!ids.includes(bound.s3_document_id))
        ||current.some(s=>s.id!==proof)) {
        return {name:null,conflict:'Привязка списка ВОР изменилась — перечитайте данные'}
      }
      return {name:bound.estimate_name,authoritative:true,bound:true}
    }
    if(current.length>1)return {name:null,conflict:'У линии файла несколько списков расценки'}
    if(current.length===1)return {name:current[0].estimate_name,authoritative:true,bound:true}
    const existing = sources.find(s => s.estimate_name === hint)
    if (existing && existing.source !== 'vor_tab') {
      return { name: null, conflict: 'Имя сметы занято другой линией файла ВОР' }
    }
    return { name: hint, authoritative: true }
  }
  const bound = boundSourcesForFile(doc, sources, groupOf)
  if (bound.length) return { name: bound[0].estimate_name, bound: true }
  const base = baseName(doc.file_name) || 'ВОР'
  const key = normName(base)
  const card = cardDocNames.find((n) => normName(n) === key)
  if (card) return { name: card }
  const byFile = sources.find((s) => s.file_name && normName(baseName(s.file_name)) === key)
  return { name: byFile ? byFile.estimate_name : base }
}
export function targetNameForFile(doc, sources, cardDocNames = [], groupOf = versionGroupIndex([doc])) {
  return targetForFile(doc, sources, cardDocNames, groupOf).name
}

// Если линия уже была расценена под H, а позже W получила закреплённое A,
// не переносим цены H или A. Только действительно разобранный файл актуальной
// обычной группы подтверждает, что объём вкладки A здесь дублируется.
// Предыдущая разобранная версия той же группы тоже подтверждает линию;
// при удалении всей группы или отсутствии подтверждения A восстанавливается.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sourceHasFileProof = (s,docId) => typeof s.source_version==='string' && s.source_version.startsWith('file:'+docId+':')
const shadowVersion = proof => 'vor2-shadow:'+proof.sourceId+':'+proof.documentId
function readShadowProof(version) {
  if(typeof version!=='string'||!version.startsWith('vor2-shadow:'))return null
  const [,sourceId,documentId]=version.split(':')
  if(!UUID.test(sourceId||'')||!UUID.test(documentId||'')||version!==shadowVersion({sourceId,documentId}))return null
  return {sourceId,documentId}
}
const positionCount = s => Number(s.positions_count ?? s.positions?.length ?? 0)

export function shadowedTabNames(files, sources) {
  const names = new Map()
  for (const doc of files || []) {
    const hint = fileEstimateHint(doc)
    if (!hint || doc.binding_conflict) continue
    const ids = fileIds(doc)
    const confirmed = sources.filter(s => s.source === 'vor_file' && s.s3_document_id
      && ids.includes(s.s3_document_id) && UUID.test(s.id||'') && UUID.test(s.s3_document_id)
      && (!doc.bound_source_id_hint||doc.bound_source_id_hint===s.id)
      && sourceHasFileProof(s,s.s3_document_id))
    if (confirmed.length === 1) {
      const proof={sourceId:confirmed[0].id,documentId:confirmed[0].s3_document_id}
      names.set(hint,proof);names.set(confirmed[0].estimate_name,proof)
    }
  }
  return names
}

// Исчезла подтверждённая ordinary группа. A сохраняла точное основание
// shadow (id старого списка H и конкретный разобранный файл). Сначала
// гасим только объём H без файла, не цену/имя/историю. Если H перепривязан
// или основание уже иное, не трогаем его; при неоднозначном orphan с
// ненулевым объёмом не включаем A второй раз, показываем явный конфликт.
export function planShadowRecovery(sources, signatures, shadowNames = new Map()) {
  const jobs=[], conflicts=[], blockedNames=new Set(), hiddenSourceIds=new Set()
  if(!signatures)return {jobs,conflicts,blockedNames,hiddenSourceIds}
  for(const a of sources) {
    if(a.source!=='vor_tab'||shadowNames.has(a.estimate_name)||!signatures.has(a.estimate_name))continue
    const proof=readShadowProof(a.source_version)
    if(!proof)continue
    const h=sources.find(s=>s.id===proof.sourceId)
    if(!h||h.source!=='vor_file'||h.s3_document_id!=null)continue
    if(!sourceHasFileProof(h,proof.documentId)) {
      if(positionCount(h)>0) {
        blockedNames.add(a.estimate_name)
        conflicts.push({doc:null,name:a.estimate_name,message:'Не удалось подтвердить прежнюю линию файла — нельзя восстановить объём сметы без проверки'})
      }
      continue
    }
    hiddenSourceIds.add(h.id)
    if(positionCount(h)>0) {
      blockedNames.add(a.estimate_name)
      if(!jobs.some(j=>j.existing.id===h.id))jobs.push({existing:h,name:h.estimate_name})
    }
  }
  return {jobs,conflicts,blockedNames,hiddenSourceIds}
}

// Файлы, которые надо (пере)загрузить: ещё не загружены этой версией. Новые — первыми; два файла в одно
// имя ВОР — берётся новый, старый отмечается skipped (позиции дал бы устаревший файл). recalc — файлы, уже загруженные этой
// версией, но разобранные до расчёта формул и без объёмов (needsVolumeRecalc): их перечитывает только служба. Отдельно от jobs:
// страница по jobs показывает «ещё не загружены» и «не загрузился», а такой список загружен.
export function planFileImports(files, sources, cardDocNames = []) {
  const jobs = [], skipped = [], recalc = [], conflicts = []
  const taken = new Map()
  const groupOf = versionGroupIndex(files)
  const sorted = [...files].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .map(doc => ({ doc, ...targetForFile(doc, sources, cardDocNames, groupOf) }))
  // Авторитетное имя не должно проиграть эвристике более свежего
  // постороннего файла. Старые немапленные списки сохраняют прежний порядок.
  sorted.sort((a,b) => Number(!!b.authoritative) - Number(!!a.authoritative))
  for (const target of sorted) {
    const { doc, name } = target
    if (!name) { conflicts.push({ doc, name: fileEstimateHint(doc), message: target.conflict }); continue }
    const existing = sources.find((s) => s.estimate_name === name) || null
    if (taken.has(name)) {
      if (target.authoritative || taken.get(name).authoritative) {
        conflicts.push({ doc, name, message: 'Имя сметы уже относится к другой линии файла ВОР' })
      } else skipped.push({ doc, name })
      continue
    }
    taken.set(name, target)
    if (existing && existing.s3_document_id === doc.id && existing.source_version === fileVersion(doc)) {
      if (needsVolumeRecalc(existing)) recalc.push({ doc, name, existing })
      continue
    }
    jobs.push({ doc, name, existing })
  }
  return { jobs, skipped, recalc, conflicts }
}

// Конфликт восстановления W может не относиться к конкретному файлу.
export const pendingViewerFileJobs = (jobs, problems) => jobs.filter(j => !problems.some(p => p.doc?.id === j.doc.id))

// Только подтверждённый снимок вкладки (docs/signatures = null при неудавшемся чтении).
// Файлам сохраняем прежний приоритет, но исчезнувший ВОР карточки не даёт объёмов
// даже если в расценке есть другой список из файла. Цены и журнал живут отдельно.
export function planTabImports(sources, docs, signatures, shadowNames = new Map()) {
  if (!docs || !signatures) return []
  const jobs = []
  const hasFiles = sources.some((s) => s.source === 'vor_file')
  const emptyVersion = estimateVersion({ count: 0 })
  const recovery=planShadowRecovery(sources,signatures,shadowNames)
  for (const existing of sources) {
    if (existing.source !== 'vor_tab') continue
    const name=existing.estimate_name, proof=shadowNames.get?.(name)
    if (shadowNames.has(name)) {
      const version=proof?shadowVersion(proof):emptyVersion
      if(existing.source_version!==version||positionCount(existing)>0)jobs.push({name,existing,positions:[],version})
      continue
    }
    if(signatures.has(name))continue
    const previous=readShadowProof(existing.source_version)
    if(previous) {
      const h=sources.find(s=>s.id===previous.sourceId)
      // W пока нет. Оставляем доказательство на будущее, пока тот же
      // orphan ещё существует (или его файл был явно удалён).
      if(h?.source==='vor_file'&&h.s3_document_id==null)continue
    }
    if (existing.source_version === emptyVersion && positionCount(existing) === 0) continue
    jobs.push({ name, existing, positions: [], version: emptyVersion })
  }
  for (const [name, positions] of docs) {
    if (shadowNames.has(name)||recovery.blockedNames.has(name)) continue
    const existing = sources.find((s) => s.estimate_name === name) || null
    // Файл главнее той же линии. Другой файл не делает прежний retained
    // список вкладки неизменяемым; новые списки при файлах не заводим.
    if (existing?.source === 'vor_file' || (hasFiles && !existing)) continue
    if (!positions.length && !existing) continue
    if (!signatures.has(name)) continue
    const version = estimateVersion(signatures.get(name))
    if (existing && existing.source_version === version) continue
    jobs.push({ name, existing, positions, version })
  }
  return jobs
}

// Только отображение: не ждём, пока служба запишет пустой состав. При неизвестном
// снимке не подменяем сохранённые позиции пустыми; файл-источники не меняем.
export function currentSourceViews(sources, signatures, docs = null, shadowNames = new Map()) {
  if (!signatures && !shadowNames.size) return sources
  const recovery=planShadowRecovery(sources,signatures,shadowNames)
  // Только при подтверждённом составе W показываем восстановление A.
  const hide=docs?recovery.hiddenSourceIds:new Set()
  const zero=s=>positionCount(s)>0?{...s,positions:[],positions_count:0}:s
  return sources.map(s => {
    if (hide.has(s.id)) return zero(s)
    if (s.source !== 'vor_tab') return s
    if (shadowNames.has(s.estimate_name)) return zero(s)
    if (!signatures) return s
    if (!signatures.has(s.estimate_name)) return zero(s)
    const proof=readShadowProof(s.source_version)
    if(proof&&recovery.blockedNames.has(s.estimate_name)&&!hide.has(proof.sourceId))return zero(s)
    const next = docs?.get(s.estimate_name)
    if (next && s.source_version !== estimateVersion(signatures.get(s.estimate_name))) {
      return { ...s, positions: next.map(p => ({ ...p, k: normName(p.name) })), positions_count: next.length }
    }
    return s
  })
}

// Списки позиций, которые больше не нужны и цен у которых нет: из вкладки «ВОР», когда появились файлы;
// от удалённого файла. С ценами — остаются (цены не трогаем никогда).
export function planCleanup(sources, rates) {
  const priced = new Set(rates.map((r) => r.estimate_name))
  const hasFiles = sources.some((s) => s.source === 'vor_file' && s.s3_document_id)
  return sources.filter((s) => !priced.has(s.estimate_name) && (
    (s.source === 'vor_tab' && hasFiles && !readShadowProof(s.source_version)) || (s.source === 'vor_file' && !s.s3_document_id)
  ))
}

// «Полностью одинаковые» позиции: то же наименование (ключ normName) и те же единицы измерения.
export const unitSignature = (p) => (p.units ? p.units.map((u) => u.unit) : [p.unit])
  .map((u) => String(u ?? '').replace(/\s+/g, ' ').trim().toLowerCase()).sort().join('|')
