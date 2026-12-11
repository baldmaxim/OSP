// Чистая модель экрана живых ВОР. Метаданные сервера — не текущие строки
// загруженной сметы; никогда не суммируем эти два независимых состава.
import { isClosedMainStatus } from './tenderStatuses.js'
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

export function liveCounts(summary) {
  if (!summary || !Array.isArray(summary.slots)) return null
  const links = summary.slots.map(currentLinkOf).filter(Boolean)
  return { live: links.length, attention: links.filter(l => l.actuality !== 'actual' || !l.fresh).length }
}
export function liveBadge(link) {
  if (!link) return { text: 'Связь отсутствует', tone: 'muted' }
  if (link.state === 'ended') return { text: 'Отвязана', tone: 'muted' }
  if (!link.current || link.state === 'frozen') return { text: 'Заморожена', tone: 'muted' }
  if (link.actuality === 'source_unavailable') return { text: 'Источник недоступен', tone: 'danger' }
  if (!link.fresh || link.actuality === 'unknown') return { text: 'Данные не актуализированы', tone: 'warn' }
  if (link.actuality === 'actual') return { text: 'Актуально', tone: 'ok' }
  if (link.actuality === 'changed') return { text: 'Есть изменения', tone: 'warn' }
  return { text: 'Не выгружено', tone: 'warn' }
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
export function freshLiveDetail(summary,slot,link,detail) {
  const s=link?.source, d=detail?.link?.source
  return !!(sameLiveDetailContext(summary,slot,link,detail) && summary.enabled===true && detail.enabled===true && !summary.readOnly && !detail.readOnly && !summary.deletedAt && !detail.tender.deletedAt && !slot.archivedAt &&
    link.current===true && link.state==='active' && detail.link.current===true && detail.link.state==='active' &&
    link.fresh===true && detail.link.fresh===true && s?.status==='ok' && s?.hasPayload===true && d?.status==='ok' && d?.hasPayload===true &&
    d.contentToken && d.contentToken===s.contentToken && detail.content?.contentToken===d.contentToken)
}
export function canShowLivePrices(summary,slot,link,detail) {
  return freshLiveDetail(summary,slot,link,detail) && !link.source.archived && !link.source.deletionMarked &&
    !detail.link.source.archived && !detail.link.source.deletionMarked && !detail.content.archived && !detail.content.deletionMarked
}
export function hasAcknowledgementChange(detail) {
  if (detail?.baseline!=='ack' || !detail.diff) return false
  const d=detail.diff
  return !!(d.tokenChanged||d.filterChanged||d.filterLabelsChanged||d.schemaChanged||d.priceChanged||d.headerChanges?.length||
    d.rows?.length||d.excludedRows?.length||Object.values(d.counts||{}).some(Boolean)||detail.link?.acknowledgedToken!==detail.content?.contentToken)
}
export function liveActions({ summary, slot, link, detail, canEdit, canLoad = canEdit, busy = false }) {
  const enabled = summary?.enabled === true && !summary.readOnly && !summary.deletedAt
  const baseWrite = enabled && summary.canEdit === true && canEdit && editableStatus(summary.status) && !slot?.archivedAt && !busy
  const writable = baseWrite && link?.state === 'active' && link.current === true
  const fresh = freshLiveDetail(summary,slot,link,detail)
  const release = lastReleaseOf(link)
  const publication = slot?.currentPublication
  const publicationStateKnown = publication === null || (publication && typeof publication.releaseId === 'string' &&
    typeof publication.s3DocumentId === 'string' && typeof publication.publicationId === 'string' && typeof publication.publishedAt === 'string')
  const publicationKnown = release && release.publicationChecked === true && release.empty === false && release.publicationError === null &&
    publicationStateKnown
  const samePublication = slot?.currentPublication?.releaseId === release?.releaseId && !!slot?.currentPublication?.s3DocumentId
  return {
    refresh: !!(enabled && isLiveTenderOpen(summary?.status) && !busy),
    unlink: !!(baseWrite && link && link.state !== 'ended' && summary.binding?.liveEnabled === true),
    acknowledge: !!(writable && fresh && hasAcknowledgementChange(detail)),
    release: !!(writable && fresh),
    publish: !!(writable && publicationKnown && !samePublication),
    load: !!(writable && canLoad && release),
    releaseRecord: release,
    samePublication,
  }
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
const transientKeys = new Map()
export function releaseRequestKey(fingerprint, { storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  makeId = () => crypto.randomUUID() } = {}) {
  let entries = []
  try { entries = JSON.parse(storage?.getItem(RELEASE_KEYS) || '[]') } catch { /* приватный режим */ }
  if (!Array.isArray(entries)) entries=[]
  const found=entries.find(e=>Array.isArray(e)&&e[0]===fingerprint&&typeof e[1]==='string'&&LIVE_HASH.test('#vor-'+e[1]))
  const key=found?.[1]||transientKeys.get(fingerprint)||makeId()
  transientKeys.set(fingerprint,key)
  while(transientKeys.size>64)transientKeys.delete(transientKeys.keys().next().value)
  try { storage?.setItem(RELEASE_KEYS,JSON.stringify([...entries.filter(e=>Array.isArray(e)&&e[0]!==fingerprint).slice(-63),[fingerprint,key]])) } catch { /* локальный ключ на сеанс */ }
  return key
}

// Успешный ответ завершает попытку; следующий явный выпуск того же токена
// должен стать новой командой, а не replay старого указателя.
export function finishReleaseRequest(fingerprint,key,{storage=typeof sessionStorage!=='undefined'?sessionStorage:null}={}) {
  if (transientKeys.get(fingerprint)===key) transientKeys.delete(fingerprint)
  try {
    const entries=JSON.parse(storage?.getItem(RELEASE_KEYS)||'[]')
    if(Array.isArray(entries))storage?.setItem(RELEASE_KEYS,JSON.stringify(entries.filter(e=>!(Array.isArray(e)&&e[0]===fingerprint&&e[1]===key))))
  } catch { /* приватный режим */ }
}

// У связи только одна незавершённая команда, общая для одиночного и
// пакетного выпуска. Сохраняем её основание на случай потери ответа/F5.
// Старый ключ с другим токеном/пакетом никогда не возвращается в работу.
const INTENTS_KEY='estimat-release-intents-v2'
let localIntents=[]
const defaultStorage=()=>typeof sessionStorage!=='undefined'?sessionStorage:null
const pointerOf=link=>[link?.lastReleaseId??null,link?.releasedToken??null]
const samePointer=(a,b)=>a?.[0]===b?.[0]&&a?.[1]===b?.[1]
function readIntents(storage) {
  if(storage)try { const entries=JSON.parse(storage.getItem(INTENTS_KEY)||'[]');return Array.isArray(entries)?entries:[] } catch { /* приватный режим */ }
  return localIntents
}
function saveIntents(entries,storage) {
  localIntents=entries.slice(-64)
  try {storage?.setItem(INTENTS_KEY,JSON.stringify(localIntents))}catch { /* приватный режим */ }
}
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
export function releasePointerMatches(summary,linkId,releaseId) {
  return !!releaseId&&(summary?.slots||[]).some(s=>(s.links||[]).some(l=>l.linkId===linkId&&l.lastReleaseId===releaseId))
}
export function confirmedAcknowledgement(summary,slot,link,detail) {
  return !!(freshLiveDetail(summary,slot,link,detail)&&link.acknowledgedAt&&detail.link.acknowledgedAt&&
    detail.baseline==='ack'&&detail.basis&&detail.diff&&!hasAcknowledgementChange(detail)&&
    link.acknowledgedToken===link.source.contentToken&&link.releasedToken!==link.source.contentToken)
}
