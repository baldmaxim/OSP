// Счётчики для страницы-хаба «Тендеры» (индикаторы «сколько сейчас в работе»).
//
// Считаем на стороне БД через count: 'exact' + head: true — строки не передаются,
// приезжает только число. Двенадцать независимых запросов уходят параллельно.
//
// ВАЖНО: условия обязаны совпадать с фильтрами самих страниц, иначе бейдж покажет
// одно число, а страница — другое:
//   • направления тендеров   — TendersPage фильтрует по tenders.department;
//   • планы затрат           — CostPlansPage;
//   • тендеры на материалы   — TendersPage (tenderType='materials');
//   • проверка КП            — fetchProposalFilesForReview() в tenderProposalFiles.js.
import { db } from '../api'
import { DEPARTMENT_KEYS } from '../utils/tenderMove'

// Статусы тендера (tenders.status) — текстовые, как в БД.
const STATUS_NOT_STARTED = 'Не начат'
const STATUS_IN_PROGRESS = 'Идет тендерная процедура'
// У тендеров на материалы свой набор статусов — materialsStatusOptions в TendersPage.jsx
// ('Не начат', 'В работе', 'Завершён', 'Не требуется'); со статусами основного тендера он не пересекается.
// Вкладка «В работе» реестра материалов — это status === 'В работе', поэтому и счётчик хаба считаем по нему.
const MATERIALS_STATUS_IN_PROGRESS = 'В работе'

// Выполнить count-запрос. Возвращает 0 при ошибке: индикатор декоративный и не
// должен ломать страницу, поэтому ошибку только логируем.
export async function runCount(label, query) {
  const { count, error } = await query
  if (error) {
    console.error(`Не удалось посчитать «${label}»:`, error.message)
    return 0
  }
  return count || 0
}

// То же, что runCount, но ошибку не прячет за нулём: onError() вызывается, и хаб показывает чип «— подпись» вместо ложного 0.
// runCount остаётся прежним (его берёт contractsHubCounters.js).
async function runCountTracked(label, query, onError) {
  const { count, error } = await query
  if (error) {
    console.error(`Не удалось посчитать «${label}»:`, error.message)
    onError()
    return 0
  }
  return count || 0
}

// Живые (не удалённые) тендеры нужного типа. objectIds — скоуп сотрудника ([] = все).
// department — направление из tenders.department ('construction' | 'warranty' |
// 'joint' | 'other'); null = без фильтра по направлению (тендеры на материалы
// показываются все сразу).
function tendersQuery({ tenderType, objectIds, department = null }) {
  let q = db.from('tenders').select('id', { count: 'exact', head: true })
  if (department) q = q.eq('department', department)
  q = q.eq('tender_type', tenderType).is('deleted_at', null)
  if (objectIds?.length) q = q.in('object_id', objectIds)
  return q
}

// Очередь «Проверка КП»: только КП, попадающие в очередь (review_required), со статусом pending. Права по направлениям: когда роли
// открыты не все — только КП тендеров этих направлений (tenders.department не пустой, у столбца NOT NULL DEFAULT 'construction').
function kpPendingQuery(objectIds, allowed = DEPARTMENT_KEYS) {
  let q = db
    .from('tender_proposal_files')
    .select('id, tenders!inner(object_id)', { count: 'exact', head: true })
    .eq('file_kind', 'commercial_proposal')
    .eq('review_required', true)
    .eq('review_status', 'pending')
  if (objectIds?.length) q = q.in('tenders.object_id', objectIds)
  if (allowed.length < DEPARTMENT_KEYS.length) q = q.in('tenders.department', allowed)
  return q
}

// Все счётчики хаба одним вызовом.
// Права по направлениям (хотфикс 17.12.2026): allowed — направления, открытые роли. Счётчики запрещённых направлений не
// запрашиваются и приходят null (страница их не рисует). vors / materials — есть ли у роли отдельные права «ВОРы и РД» и
// «Тендеры на материалы»: они открывают свои разделы независимо от направлений. Без параметров — все счётчики, как у администратора.
// Ответ: счётчики и failed — ключи, чей запрос вернул ошибку (у них 0 — не число, а отсутствие данных); порядок — как в ответе.
export async function fetchTenderHubCounters(objectIds = [], { allowed = DEPARTMENT_KEYS, vors = true, materials: materialsRight = true } = {}) {
  const has = (key) => allowed.includes(key)
  const construction = () => tendersQuery({ tenderType: 'main', objectIds, department: 'construction' })
  // Тендеры на материалы — только основное строительство (как на странице).
  const materials = () => tendersQuery({ tenderType: 'materials', objectIds, department: 'construction' })
  const warranty = () => tendersQuery({ tenderType: 'main', objectIds, department: 'warranty' })
  const joint = () => tendersQuery({ tenderType: 'main', objectIds, department: 'joint' })
  const other = () => tendersQuery({ tenderType: 'main', objectIds, department: 'other' })
  // Счётчики ОС — только если ОС разрешена; «ВОРы и РД» и материалы — ещё и по своим правам. Нет права — не запрашиваем.
  const skip = Promise.resolve(null)
  const failedKeys = new Set()
  const ifAllowed = (key, ok, label, query) => (ok ? runCountTracked(label, query(), () => failedKeys.add(key)) : skip)
  const construct = has('construction')
  const vorOk = construct || vors
  const materialsOk = construct || materialsRight

  const [
    constructionInProgress,
    warrantyInProgress,
    jointInProgress,
    otherInProgress,
    kpPending,
    vorNotStarted,
    vorInProgress,
    costPlanNotStarted,
    costPlanInProgress,
    costPlanAwaitingKp,
    materialsNotStarted,
    materialsInProgress,
  ] = await Promise.all([
    ifAllowed('constructionInProgress', construct, 'тендеры в работе', () => construction().eq('status', STATUS_IN_PROGRESS)),
    ifAllowed('warrantyInProgress', has('warranty'), 'гарантия: в работе', () => warranty().eq('status', STATUS_IN_PROGRESS)),
    ifAllowed('jointInProgress', has('joint'), 'совместные: в работе', () => joint().eq('status', STATUS_IN_PROGRESS)),
    ifAllowed('otherInProgress', has('other'), 'прочее: в работе', () => other().eq('status', STATUS_IN_PROGRESS)),
    ifAllowed('kpPending', allowed.length > 0, 'КП на проверке', () => kpPendingQuery(objectIds, allowed)),
    // На страницах ВОРов и планов затрат пустой статус трактуется как «не начат».
    ifAllowed('vorNotStarted', vorOk, 'ВОРы: не начат', () => construction().or('vor_status.is.null,vor_status.eq.not_started')),
    ifAllowed('vorInProgress', vorOk, 'ВОРы: в работе', () => construction().eq('vor_status', 'in_progress')),
    ifAllowed('costPlanNotStarted', construct, 'планы затрат: не начат', () => construction().or('cost_plan_status.is.null,cost_plan_status.eq.not_started')),
    ifAllowed('costPlanInProgress', construct, 'планы затрат: в работе', () => construction().eq('cost_plan_status', 'in_progress')),
    ifAllowed('costPlanAwaitingKp', construct, 'планы затрат: ожидание КП', () => construction().eq('cost_plan_status', 'awaiting_kp')),
    ifAllowed('materialsNotStarted', materialsOk, 'материалы: не начат', () => materials().eq('status', STATUS_NOT_STARTED)),
    ifAllowed('materialsInProgress', materialsOk, 'материалы: в работе', () => materials().eq('status', MATERIALS_STATUS_IN_PROGRESS)),
  ])

  const counters = {
    constructionInProgress,
    warrantyInProgress,
    jointInProgress,
    otherInProgress,
    kpPending,
    vorNotStarted,
    vorInProgress,
    costPlanNotStarted,
    costPlanInProgress,
    costPlanAwaitingKp,
    materialsNotStarted,
    materialsInProgress,
  }
  return { ...counters, failed: Object.keys(counters).filter((key) => failedKeys.has(key)) }
}
