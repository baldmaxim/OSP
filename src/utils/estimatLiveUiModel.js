// Чистая модель экрана живых ВОР. Метаданные сервера — не текущие строки
// загруженной сметы; никогда не суммируем эти два независимых состава.
import { isClosedMainStatus } from './tenderStatuses.js'
export const LIVE_HASH = /^#vor-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const identity = value => String(value ?? '').toLowerCase()
export const liveSlotFromHash = hash => LIVE_HASH.exec(hash || '')?.[1]?.toLowerCase() ?? null
export const liveVorHref = (tenderId, slotId) => `/tenders/${encodeURIComponent(tenderId)}?tab=package#vor-${encodeURIComponent(slotId)}`
export const liveTreeKey = slotId => `live:${slotId}`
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
    const docName = slot.estimateName && docNames.includes(slot.estimateName) && !used.has(slot.estimateName)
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
export function liveActions({ summary, slot, link, detail, canEdit, canLoad = canEdit, busy = false }) {
  const enabled = summary?.enabled === true && !summary.readOnly && !summary.deletedAt
  const baseWrite = enabled && summary.canEdit === true && canEdit && editableStatus(summary.status) && !slot?.archivedAt && !busy
  const writable = baseWrite && link?.state === 'active' && link.current === true
  const source = detail?.link?.source
  const currentDetail = detail?.link?.linkId === link?.linkId && detail?.slot?.targetVersion === slot?.targetVersion
  const fresh = currentDetail && link?.fresh === true && detail?.link?.fresh === true && source?.hasPayload && source?.contentToken &&
    source.contentToken === link?.source?.contentToken && detail?.content?.contentToken === source.contentToken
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
    acknowledge: !!(writable && fresh),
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
