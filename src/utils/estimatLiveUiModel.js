// Чистая модель экрана живых ВОР. Метаданные сервера — не текущие строки
// загруженной сметы; никогда не суммируем эти два независимых состава.
import { isClosedMainStatus } from './tenderStatuses.js'
import { estimatActuality } from './estimatLiveDiff.js'
export const LIVE_HASH = /^#vor-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const identity = value => String(value ?? '').toLowerCase()
export const liveSlotFromHash = hash => LIVE_HASH.exec(hash || '')?.[1]?.toLowerCase() ?? null
export const liveVorHref = (tenderId, slotId) => `/tenders/${encodeURIComponent(tenderId)}?tab=package#vor-${encodeURIComponent(slotId)}`
export const liveTreeKey = slotId => `live:${slotId}`
export const hasNonEndedLink = slot => !!slot?.links?.some(l=>l.state!=='ended')
export const currentLinkOf = slot => slot?.links?.find(l => l.current && l.state === 'active') ?? null
export const displayLinkOf = slot => currentLinkOf(slot) || slot?.links?.find(l => l.state === 'frozen') || slot?.links?.[0] || null
export const lastReleaseOf = link => link?.releases?.find(r => r.releaseId === link.lastReleaseId) ?? null
export const isLiveTenderOpen = status => !!status && !isClosedMainStatus(status)
const editableStatus = status => ['Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов'].includes(status)

// Сервер подтверждает успешное чтение, а часы страницы ограничивают срок
// этого подтверждения. Правила возраста и suspended ×3 — те же, что в службе.
export function freshLiveLink(link,intervalSec,now=Date.now()) {
  return link?.current===true&&link.state==='active'&&link.fresh===true&&
    Number.isFinite(intervalSec)&&intervalSec>0&&
    estimatActuality(link.source,link.releasedToken??null,{intervalSec,now}).fresh
}
export function nextLiveExpiry(links,intervalSec,now=Date.now()) {
  let earliest=Infinity
  for(const link of links||[]){
    if(!freshLiveLink(link,intervalSec,now))continue
    const okAt=link.source.okAt
    const checked=okAt instanceof Date?okAt.getTime():typeof okAt==='number'?okAt:Date.parse(okAt)
    const expiry=checked+2*intervalSec*(link.source.intervalMultiplier??1)*1000+1
    if(Number.isFinite(expiry)&&expiry<earliest)earliest=expiry
  }
  return Number.isFinite(earliest)?earliest:null
}

export function liveCounts(summary,now=Date.now()) {
  if (!summary || !Array.isArray(summary.slots)) return null
  const links = summary.slots.map(currentLinkOf).filter(Boolean)
  return { live: links.length, attention: links.filter(l => l.actuality !== 'actual' || !freshLiveLink(l,summary.intervalSec,now)).length }
}
export function liveBadge(link,intervalSec,now=Date.now()) {
  if (!link) return { text: 'Связь отсутствует', tone: 'muted' }
  if (link.state === 'ended') return { text: 'Отвязана', tone: 'muted' }
  if (!link.current || link.state === 'frozen') return { text: 'Заморожена', tone: 'muted' }
  if (link.actuality === 'source_unavailable') return { text: 'Источник недоступен', tone: 'danger' }
  if (!freshLiveLink(link,intervalSec,now) || link.actuality === 'unknown') return { text: 'Данные не актуализированы', tone: 'warn' }
  if (link.actuality === 'actual') {
    const release = lastReleaseOf(link)
    return { text: release ? `Совпадает с выпуском №${release.seq}` : 'Состав совпадает с выпуском', tone: 'ok' }
  }
  if (link.actuality === 'changed') return { text: 'Есть изменения', tone: 'warn' }
  return { text: 'Выпуск ещё не создан', tone: 'warn' }
}
export function mergeLiveVorTree(docNames = [], items = [], slots = []) {
  const count = new Map()
  for (const row of items) {
    const name = row.estimate_name || 'Основная смета'
    count.set(name, (count.get(name) || 0) + 1)
  }
  const used = new Set()
  const live = slots.map(slot => {
    const docName = hasNonEndedLink(slot) && slot.estimateName && docNames.includes(slot.estimateName) && !used.has(slot.estimateName)
      ? slot.estimateName : null
    if (docName) used.add(docName)
    return { key: liveTreeKey(slot.slotId), slot, docName, count: docName ? count.get(docName) || 0 : null }
  })
  const byDoc = new Map(live.filter(x => x.docName).map(x => [x.docName, x]))
  return [...docNames.map(docName => byDoc.get(docName) || { key: docName, docName, count: count.get(docName) || 0, slot: null }),
    ...live.filter(x => !x.docName)]
}

export function canViewLivePrices({ allowed, previewActive, scopeIds = [], objectId }) {
  return !!allowed && !previewActive && !!objectId && (!scopeIds.length || scopeIds.some(id => identity(id) === identity(objectId)))
}
// Свежесть проверяем по обеим проекциям и точному контексту. Кэш
// допустим для показа последнего снимка, не для цен и принятия.
export function sameLiveDetailContext(summary,slot,link,detail) {
  return !!(detail && link && detail.tender?.tenderId===summary.tenderId && detail.tender?.objectId===summary.objectId &&
    detail.link?.linkId===link.linkId && detail.link.tenderId===summary.tenderId && detail.link.objectId===link.objectId &&
    (!link.current || link.objectId===summary.objectId) &&
    detail.slot?.slotId===slot?.slotId && detail.slot?.targetVersion===slot?.targetVersion)
}
// Прежняя деталь годна на время фонового перечитывания той же связи, только
// если её состояние совпадает со сводкой: тот же состав, базисы и признаки
// источника. Время проверки может отличаться — свежесть считается отдельно.
export function sameLiveDetailState(link, detail) {
  const a = link, b = detail?.link
  return !!(a && b && a.linkId === b.linkId && a.state === b.state && a.current === b.current &&
    a.source?.contentToken === b.source?.contentToken && a.source?.status === b.source?.status &&
    a.source?.hasPayload === b.source?.hasPayload &&
    !!a.source?.archived === !!b.source?.archived && !!a.source?.deletionMarked === !!b.source?.deletionMarked &&
    a.acknowledgedToken === b.acknowledgedToken && a.releasedToken === b.releasedToken &&
    a.lastReleaseId === b.lastReleaseId && !!a.priceChanged === !!b.priceChanged)
}
export function freshLiveDetail(summary,slot,link,detail,now=Date.now()) {
  const s=link?.source, d=detail?.link?.source
  return !!(sameLiveDetailContext(summary,slot,link,detail) && summary.enabled===true && detail.enabled===true && !summary.readOnly && !detail.readOnly && !summary.deletedAt && !detail.tender.deletedAt && !slot.archivedAt &&
    link.current===true && link.state==='active' && detail.link.current===true && detail.link.state==='active' &&
    freshLiveLink(link,summary.intervalSec,now) && freshLiveLink(detail.link,detail.intervalSec,now) && s?.status==='ok' && s?.hasPayload===true && d?.status==='ok' && d?.hasPayload===true &&
    d.contentToken && d.contentToken===s.contentToken && detail.content?.contentToken===d.contentToken)
}
export function canShowLivePrices(summary,slot,link,detail,now=Date.now()) {
  return freshLiveDetail(summary,slot,link,detail,now) && !link.source.archived && !link.source.deletionMarked &&
    !detail.link.source.archived && !detail.link.source.deletionMarked && !detail.content.archived && !detail.content.deletionMarked
}
export function hasAcknowledgementChange(detail) {
  if (detail?.baseline!=='ack' || !detail.diff) return false
  const d=detail.diff
  return !!(d.tokenChanged||d.filterChanged||d.filterLabelsChanged||d.schemaChanged||d.priceChanged||d.headerChanges?.length||
    d.rows?.length||d.excludedRows?.length||Object.values(d.counts||{}).some(Boolean)||detail.link?.acknowledgedToken!==detail.content?.contentToken)
}
// Выпуск — книга EstiMat (getVorBook): без операции книги в спецификации EstiMat «Сформировать выпуск» недоступен.
// Сводка: releaseBook 'available' | 'not_in_api' | 'unknown'; поля нет (старый сервер) — как «не проверено».
export const releaseBookReady = summary => summary?.releaseBook === 'available'
const RELEASE_BOOK_REASON = {
  not_in_api: 'EstiMat пока не отдаёт книгу ВОР',
  unknown: 'Не удалось проверить, отдаёт ли EstiMat книгу ВОР',
}
// Подпись причины, по которой выпуск недоступен из-за книги; null — книга доступна.
export const releaseBookReason = summary => releaseBookReady(summary) ? null
  : RELEASE_BOOK_REASON[summary?.releaseBook === 'not_in_api' ? 'not_in_api' : 'unknown']
export function liveActions({ summary, slot, link, detail, canEdit, canLoad = canEdit, detailConfirmed=true, detailDenied=false, busy = false, now=Date.now() }) {
  const enabled = summary?.enabled === true && !summary.readOnly && !summary.deletedAt
  const baseWrite = enabled && summary.canEdit === true && canEdit && detailConfirmed && editableStatus(summary.status) && !slot?.archivedAt && !busy
  const writable = baseWrite && link?.state === 'active' && link.current === true
  const fresh = freshLiveDetail(summary,slot,link,detail,now)
  const release = lastReleaseOf(link)
  const publication = slot?.currentPublication
  const publicationStateKnown = publication === null || (publication && typeof publication.releaseId === 'string' &&
    typeof publication.s3DocumentId === 'string' && typeof publication.publicationId === 'string' && typeof publication.publishedAt === 'string')
  const publicationKnown = release && release.publicationChecked === true && release.empty === false && release.publicationError === null &&
    publicationStateKnown
  const samePublication = !!(publicationStateKnown && release && publication?.releaseId === release.releaseId)
  // Готовый выпуск принадлежит локальному контуру: ему не нужен новый
  // ответ внешнего EstiMat. SQL25 и отдельные права должны быть подтверждены
  // именно текущей сводкой. Старый ответ без этих полей — запрет.
  const actualSlot=summary?.slots?.find(s=>s.slotId===slot?.slotId)
  const actualLink=currentLinkOf(actualSlot)
  const localReady=summary?.publicationReady===true&&summary.publicationEnabled===true&&summary.readOnly===false&&!summary.deletedAt&&
    summary.binding?.liveEnabled===true&&editableStatus(summary.status)&&!busy&&!detailDenied&&slot&&!slot.archivedAt&&
    actualSlot&&!actualSlot.archivedAt&&typeof slot.targetVersion==='string'&&/^[1-9]\d*$/.test(slot.targetVersion)&&
    actualSlot.targetVersion===slot.targetVersion&&link?.current===true&&link.state==='active'&&actualLink?.linkId===link.linkId&&
    actualLink.lastReleaseId===release?.releaseId&&typeof release?.releaseId==='string'&&!!lastReleaseOf(actualLink)

  return {
    refresh: !!(enabled && isLiveTenderOpen(summary?.status) && !busy),
    unlink: !!(baseWrite && link && link.state !== 'ended' && summary.binding?.liveEnabled === true),
    acknowledge: !!(writable && fresh && hasAcknowledgementChange(detail)),
    release: !!(writable && fresh && releaseBookReady(summary)),
    // Причина для видимой подписи: только когда выпуск остановила именно книга (остальное разрешало бы действие).
    releaseBookNote: writable && fresh ? releaseBookReason(summary) : null,
    // Последний выпуск — машинная книга ОСП прежнего образца, а книга EstiMat уже доступна: «Совпадает с выпуском №N»
    // говорит только о составе, участникам нужен новый выпуск (сервер сформирует его и при том же составе).
    legacyReleaseNote: writable && fresh && releaseBookReady(summary) && release && !isEstimatBookRelease(release)
      ? `Выпуск №${release.seq} — книга ОСП прежнего образца. Сформируйте новый выпуск и опубликуйте его, чтобы участники получили книгу EstiMat.`
      : null,
    publish: !!(localReady && canEdit && summary.canPublish===true && summary.publicationStorageReady===true && publicationKnown && !samePublication),
    load: !!(localReady && canLoad && summary.canLoad===true && release.publicationChecked===true),
    releaseRecord: release,
    publication: publicationStateKnown ? publication : undefined,
    samePublication,
  }
}
// Версия обработки новых выпусков: сохранённый файл — книга EstiMat как есть (getVorBook). У прежних выпусков (машинная
// книга ОСП, 'estimat-vor-1') другое значение. Клиент держит свою константу: серверное значение — тот же литерал (контракт потоков).
export const ESTIMAT_BOOK_GENERATOR_VERSION = 'estimat-book-1'
export const isEstimatBookRelease = release => release?.generatorVersion === ESTIMAT_BOOK_GENERATOR_VERSION
export const ESTIMAT_BOOK_LABEL = 'Книга EstiMat'
// Подпись происхождения выпуска для истории; у прежних выпусков подписи нет.
export const releaseOriginLabel = release => isEstimatBookRelease(release) ? ESTIMAT_BOOK_LABEL : null
// Шапка книги (объект, адрес, шифры) читается в момент выпуска: повтор готового выпуска того же состава отдаёт прежний файл,
// поэтому изменённая позже в EstiMat шапка в него не попадёт. dateText — уже отформатированная дата выпуска.
export const releaseHeaderHint = (release, dateText) => isEstimatBookRelease(release) && dateText
  ? `Шапка книги (объект, адрес, шифры) — на ${dateText}` : null

// Ключ наименования справочников книги EstiMat (refNameKey): trim, пробелы и NBSP схлопнуты, нижний регистр; «ё» не сводится к «е».
export const estimatNameKey = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
const SUPERSCRIPT_DIGITS = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' }
// Единица сравнивается так же, как в EstiMat: trim, схлопнутые пробелы, надстрочные цифры (м² = м2), без учёта регистра.
const unitKey = value => estimatNameKey(String(value ?? '').replace(/[⁰¹²³⁴-⁹]/g, ch => SUPERSCRIPT_DIGITS[ch] ?? ch))
function collectUnitConflicts(items, kind, out) {
  const byName = new Map()
  for (const item of items) {
    const key = estimatNameKey(item?.description)
    if (!key) continue // пустые наименования в справочник книги не попадают
    let entry = byName.get(key)
    if (!entry) { entry = { kind, name: String(item.description).trim().replace(/\s+/g, ' '), units: new Map() }; byName.set(key, entry) }
    const unit = unitKey(item.unit)
    if (!entry.units.has(unit)) entry.units.set(unit, String(item.unit ?? '').trim().replace(/\s+/g, ' '))
  }
  for (const entry of byName.values()) if (entry.units.size > 1) out.push({ kind, name: entry.name, units: [...entry.units.values()] })
}
// Наименования работ и (отдельно) материалов текущего состава, у которых по ключу EstiMat больше одной единицы.
// Порядок наименований — по первому появлению в составе: сначала работы, затем материалы. Какая единица останется в справочнике
// книги, клиент не знает: EstiMat берёт первую по порядку листа «КП» (работы перегруппированы по разделам, материалы — по
// sort_order, created_at, id), а он клиенту недоступен — поэтому текст не называет победившую единицу.
export function estimatUnitConflicts(content) {
  const works = Array.isArray(content?.rows) ? content.rows : []
  const out = []
  collectUnitConflicts(works, 'work', out)
  collectUnitConflicts(works.flatMap(row => Array.isArray(row?.materials) ? row.materials : []), 'material', out)
  return out
}
const UNIT_EXAMPLES = 5
const pluralName = n => n % 100 >= 11 && n % 100 <= 14 ? 'наименований' : n % 10 === 1 ? 'наименование' : n % 10 >= 2 && n % 10 <= 4 ? 'наименования' : 'наименований'
// Текст предупреждения или null, если разных единиц у одного наименования нет. Выпуск не блокируется.
export function estimatUnitWarning(content) {
  const conflicts = estimatUnitConflicts(content)
  if (!conflicts.length) return null
  const shown = conflicts.slice(0, UNIT_EXAMPLES).map(c => `${c.name} (${c.units.map(u => u || 'без ед.').join(', ')})`)
  const rest = conflicts.length - shown.length
  return `В книге EstiMat ${conflicts.length} ${pluralName(conflicts.length)} с разными единицами — справочник книги оставит одну, первую по порядку листа «КП»: ${shown.join('; ')}${rest > 0 ? `; и ещё ${rest}` : ''}`
}

export function publicationReason(release) {
  if (!release) return null
  if (release.publicationChecked !== true || !Object.hasOwn(release, 'publicationError')) return 'Пригодность выпуска к публикации ещё не подтверждена'
  const labels = { empty: 'Пустой выпуск: только архив и загрузка состава', too_large: 'Файл больше допустимого для кабинета',
    too_many: 'Слишком много позиций для публикации', bid_position_limits: 'Позиции не соответствуют ограничениям кабинета' }
  return labels[release.publicationError] || (release.empty ? labels.empty : null)
}
export function estimateVersionFor(versions, name) {
  if (!Array.isArray(versions) || !name) throw new Error('Не удалось подтвердить текущую версию ВОР')
  const current = versions.filter(v => v.estimate_name === name && v.superseded_at == null)
  if (current.length > 1 || current.some(v => !v.id)) throw new Error('Не удалось подтвердить текущую версию ВОР')
  return current[0]?.id ?? null
}
export function liveNotifications(items, scopeIds = []) {
  const allowed = new Set(scopeIds.map(identity))
  const unique = new Set()
  return (items || []).flatMap(item => {
    if (!item?.linkId || !item.slotId || !item.tenderId || !item.objectId || !item.contentToken ||
        (allowed.size && !allowed.has(identity(item.objectId)))) return []
    const key = `estimat_vor:${item.linkId}:${item.changeKey || item.contentToken}`
    if (unique.has(key)) return []
    unique.add(key)
    return [{ kind: 'estimat_vor', id: item.linkId, key, title: 'Изменения живой ВОР', objectName: item.objectName || 'Объект',
      subtitle: item.slotName, badge: item.tenderNumber == null ? null : `№${item.tenderNumber}`,
      date: item.checkedAt, days: 0, to: liveVorHref(item.tenderId, item.slotId) }]
  })
}

// Сессионный ключ повторной команды нужен и после F5/перехода на другой
// слот. Только непрозрачный contentToken, никакой priceToken.
const RELEASE_KEYS = 'estimat-release-requests'
const INTENTS_KEY='estimat-release-intents-v2'
// Даже когда чтение доступно, quota может запретить запись. После первой
// ошибки хранилище для этого ключа больше не авторитетно до конца страницы.
// Иначе успешное завершение попытки снова прочитает её старый UUID.
const storageStates=new WeakMap(), fallbackStates=new Map()
let storageResolved=false, resolvedStorage=null
function defaultStorage() {
  // Один безопасный getter на страницу: дальнейший отказ getter не
  // переключит уже начатую попытку в другой, пустой карман памяти.
  if(!storageResolved){storageResolved=true;try{resolvedStorage=globalThis.sessionStorage||null}catch{resolvedStorage=null}}
  return resolvedStorage
}
function storageState(storage,key) {
  let bucket=fallbackStates
  if(storage){
    bucket=storageStates.get(storage)
    if(!bucket){bucket=new Map();storageStates.set(storage,bucket)}
  }
  if(!bucket.has(key))bucket.set(key,{entries:[],failed:!storage})
  return bucket.get(key)
}
function readEntries(storage,key) {
  const state=storageState(storage,key)
  if(!state.failed)try{
    const stored=JSON.parse(storage.getItem(key)||'[]')
    state.entries=Array.isArray(stored)?stored:[]
  }catch{state.failed=true}
  return state.entries
}
function saveEntries(storage,key,entries) {
  const state=storageState(storage,key)
  state.entries=entries.slice(-64)
  if(!state.failed)try{storage.setItem(key,JSON.stringify(state.entries))}catch{state.failed=true}
}
export function releaseRequestKey(fingerprint, { storage=defaultStorage(),makeId=()=>crypto.randomUUID() } = {}) {
  const entries=readEntries(storage,RELEASE_KEYS).filter(Array.isArray)
  const found=entries.find(e=>e[0]===fingerprint&&typeof e[1]==='string'&&LIVE_HASH.test('#vor-'+e[1]))
  const key=found?.[1]||makeId()
  saveEntries(storage,RELEASE_KEYS,[...entries.filter(e=>e[0]!==fingerprint),[fingerprint,key]])
  return key
}
export function finishReleaseRequest(fingerprint,key,{storage=defaultStorage()}={}) {
  saveEntries(storage,RELEASE_KEYS,readEntries(storage,RELEASE_KEYS).filter(e=>!(Array.isArray(e)&&e[0]===fingerprint&&e[1]===key)))
}

// У связи только одна незавершённая команда, общая для одиночного и
// пакетного выпуска. Сохраняем её основание на случай потери ответа/F5.
// Старый ключ с другим токеном/пакетом никогда не возвращается в работу.
const pointerOf=link=>[link?.lastReleaseId??null,link?.releasedToken??null]
const samePointer=(a,b)=>a?.[0]===b?.[0]&&a?.[1]===b?.[1]
const readIntents=storage=>readEntries(storage,INTENTS_KEY).filter(e=>e&&typeof e.linkId==='string'&&typeof e.key==='string'&&Array.isArray(e.baseline))
const saveIntents=(entries,storage)=>saveEntries(storage,INTENTS_KEY,entries)
function observeIntent(intent,accessKey,link) {
  if(intent.accessKey!==accessKey)return null
  const pointer=pointerOf(link)
  if(intent.observed)return samePointer(intent.observed,pointer)?intent:null
  if(samePointer(intent.baseline,pointer))return intent
  // Потерянный ответ мог создать именно запрошенный выпуск. Пока
  // наблюдается этот указатель, повтор той же команды сохраняет ключ.
  if(pointer[0]&&pointer[1]===intent.token)return {...intent,observed:pointer}
  return null
}
export function observeReleaseIntents(summary,accessKey,{storage=defaultStorage()}={}) {
  const byLink=new Map((summary?.slots||[]).flatMap(s=>(s.links||[]).map(l=>[l.linkId,l])))
  const entries=readIntents(storage).flatMap(intent=>{
    const link=byLink.get(intent.linkId)
    if(!link)return [intent]
    const observed=observeIntent(intent,accessKey,link)
    return observed?[observed]:[]
  })
  saveIntents(entries,storage)
}
export function beginReleaseIntent({accessKey,link,token,batchId=null},{storage=defaultStorage(),makeId=()=>crypto.randomUUID()}={}) {
  const entries=readIntents(storage), old=entries.find(e=>e.linkId===link.linkId)
  const pending=old&&observeIntent(old,accessKey,link)
  const intent=pending&&pending.token===token&&pending.batchId===batchId&&LIVE_HASH.test('#vor-'+pending.key)
    ? pending : {accessKey,linkId:link.linkId,token,batchId,key:makeId(),baseline:pointerOf(link),observed:null}
  saveIntents([...entries.filter(e=>e.linkId!==link.linkId),intent],storage)
  return intent.key
}
export function finishReleaseIntent(linkId,key,{storage=defaultStorage()}={}) {
  // Запоздалый ответ не удалит более новую, уже явно выбранную попытку.
  saveIntents(readIntents(storage).filter(e=>!(e.linkId===linkId&&e.key===key)),storage)
}
// Релиз старой/завершённой связи остаётся в истории, но не становится
// текущим выпуском заменившей её связи даже при совпадении lastReleaseId.
export function currentReleaseLink(summary,slotId) {
  const slot=summary?.slots?.find(s=>s.slotId===slotId)
  return slot&&!slot.archivedAt?currentLinkOf(slot):null
}
export function releasePointerMatches(summary,slotId,linkId,releaseId) {
  const current=currentReleaseLink(summary,slotId)
  return !!releaseId&&current?.linkId===linkId&&current.lastReleaseId===releaseId
}
export function releasePointerNotice(summary,slotId,linkId) {
  return currentReleaseLink(summary,slotId)?.linkId===linkId
    ? 'Выпуск сохранён, но текущий выпуск уже изменился. Сформируйте нужный состав заново.'
    : 'Выпуск сохранён для исходной связи, которая уже не текущая. Сформируйте нужный состав текущей связи.'
}
export const liveScopeDenied=error=>[401,403,404].includes(error?.status)

export function confirmedAcknowledgement(summary,slot,link,detail,now=Date.now()) {
  return !!(freshLiveDetail(summary,slot,link,detail,now)&&link.acknowledgedAt&&detail.link.acknowledgedAt&&
    detail.baseline==='ack'&&detail.basis&&detail.diff&&!hasAcknowledgementChange(detail)&&
    link.acknowledgedToken===link.source.contentToken&&link.releasedToken!==link.source.contentToken)
}

// Подтверждаем текущий обычный файл именно по событию публикации. Старый
// publishedAt выпуска не доказывает, что этот POST создал новую версию.
export function observedPublication(summary,slotId,releaseId,{previousId=null,resultId=null,requireNew=false}={}) {
  const p=summary?.slots?.find(s=>s.slotId===slotId)?.currentPublication
  return !!(p&&p.releaseId===releaseId&&typeof p.publicationId==='string'&&p.publicationId&&typeof p.s3DocumentId==='string'&&p.s3DocumentId&&
    typeof p.publishedAt==='string'&&(!resultId||p.publicationId===resultId)&&(!requireNew||p.publicationId!==previousId))
}

// Только подтверждённые текущие публикации, не seq последнего выпуска.
// Стабильная подпись нужна для перечитывания обычных файлов, в том числе
// когда COMMIT произошёл позже первого чтения после потери HTTP-ответа.
export function currentPublicationSignature(summary) {
  if(summary?.publicationReady!==true||!Array.isArray(summary.slots))return null
  const pointers=[]
  for(const slot of summary.slots){
    if(!slot||typeof slot!=='object')return null
    const p=slot.currentPublication
    if(p===null)continue
    if(!p||[slot.slotId,p.publicationId,p.releaseId,p.s3DocumentId].some(v=>typeof v!=='string'||!v))return null
    pointers.push([slot.slotId,p.publicationId,p.releaseId,p.s3DocumentId])
  }
  return JSON.stringify(pointers.sort((a,b)=>a[0].localeCompare(b[0])))
}
