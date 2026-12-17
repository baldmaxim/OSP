import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { db } from '../api'
import { useRole } from './RoleContext'
import { estimat } from '../api/estimat'
import { loadEstimatNotifications } from '../services/estimatLive'
import { liveNotifications } from '../utils/estimatLiveUiModel'
import { chunkList } from '../utils/inChunks'
import { allowedTenderDepts, keepTenderDeptItems, withDeptsFilter } from '../utils/tenderDeptSelection'
import { DEPARTMENT_KEYS } from '../utils/tenderMove'
import { fetchAllRows } from '../utils/fetchAllRows'
import { revisionTitle } from '../utils/supplyVorVersions'
import {
  RECENT_DAYS, docCheckNotifications, isSiteStaffRole, tenderStatusNotifications,
} from '../utils/siteNotifications'

// Уведомления о приближающемся завершении тендеров и договоров.
// Считаются на лету из дат (без таблицы в БД и без крон-задач): при загрузке
// приложения тянем не завершённые тендеры/договоры, у которых дата окончания
// в пределах ближайших 5 дней или уже прошла, и формируем список. Отметка
// «прочитано» хранится в localStorage.
//
// Даты «окончания»:
//   тендер   → tender_end_date (окончание тендерной процедуры)
//   договор  → signed_date     (планируемая дата подписания)
//   задача   → due_date        (крайний срок; просроченные тоже показываем)
//   ВОР      → сметный отдел обновил ВОР тендера, а снабжение изменения ещё не смотрело (версии ВОР, миграция
//              20261029) — тем, кто правит «Тендеры на материалы»; снимается, когда изменения отметили просмотренными
//
// Руководитель строительства и экономист объекта (11.11.2026, решение пользователя) видят другое — utils/siteNotifications.js:
// статус тендеров и заявок (на проверку ДП/ДС и на заключение ДП) своих объектов (смена статуса — снова непрочитано);
// проверки КП и сроков договоров у них нет. Задачи и изменения ВОР — по правам, как у всех.
//
// Перечитывается при входе и тихо — при возврате на вкладку браузера, не чаще раза в RETURN_REFRESH_MS.
//
// Ключ уведомления СТАБИЛЕН для конкретной сущности (tender:<id>, contract:<id>,
// kp_review:<id>:<status>) и НЕ зависит от количества дней до срока. Поэтому один
// раз прочитанное уведомление остаётся прочитанным — при пересчёте списка, смене дня,
// перезагрузке или ремаунте оно не «всплывает» снова непрочитанным. (Раньше ключ
// включал «бакет» дней 5/3/0 — из-за этого прочитанные уведомления периодически
// снова становились непрочитанными; это и была причина цикличных повторов.)

const NotificationsContext = createContext(null)

// v2: начинаем отсчёт заново с сегодняшнего дня (прежние/просроченные уведомления
// и их отметки «прочитано» сбрасываются — bump ключа обнуляет старое состояние).
const READ_KEY = 'notifications_read_v2'
const HORIZON_DAYS = 5
// task 431: недавно проверенные КП попадают в уведомления в течение N дней после проверки.
const REVIEW_LOOKBACK_DAYS = 14
const RETURN_REFRESH_MS = 5 * 60 * 1000

// Таблицы или колонки ещё нет (база раньше миграции) — источник пропускаем, остальные уведомления работают.
const missingSchema = (error) => ['42P01', '42703', 'PGRST200', 'PGRST204', 'PGRST205'].includes(error?.code)
const EMPTY = Promise.resolve({ data: [], error: null })

// Завершённые статусы, по которым не уведомляем.
const TENDER_DONE = new Set(['Завершен', 'Завершён', 'Принято в работу', 'Перезапуск'])
const CONTRACT_DONE = new Set(['completed'])

function todayMidnight() {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

// Дней до даты: >0 впереди, 0 сегодня, <0 просрочено.
function daysUntil(dateStr) {
  const d = new Date(dateStr)
  d.setHours(0, 0, 0, 0)
  return Math.round((d - todayMidnight()) / 86400000)
}

function toDateOnlyString(d) {
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function loadReadSet() {
  try {
    const raw = localStorage.getItem(READ_KEY)
    const arr = raw ? JSON.parse(raw) : []
    // Миграция: старые ключи с бакетом дней (`tender:<id>:d5`) приводим к стабильному
    // виду (`tender:<id>`), чтобы ранее прочитанные уведомления не всплыли снова после
    // перехода на стабильные ключи.
    const norm = (Array.isArray(arr) ? arr : []).map(k =>
      typeof k === 'string' ? k.replace(/:(d0|d3|d5)$/, '') : k
    )
    return new Set(norm)
  } catch {
    return new Set()
  }
}

// Направления тендеров по их id — для отбора живых ВОР EstiMat по правам направлений; ошибка запроса — исключение (отбор тогда
// отбрасывает все пункты).
async function loadTenderDepartments(ids) {
  const parts = await Promise.all(chunkList(ids).map((chunk) => db.from('tenders').select('id, department').in('id', chunk)))
  const failed = parts.find((p) => p.error)
  if (failed) throw failed.error
  return parts.flatMap((p) => p.data || [])
}

export function NotificationsProvider({ children }) {
  const { isLoggedIn, isEmployee, canView, canEdit, scopedObjectIds, user, role, previewActive } = useRole()
  // canView — нестабильная функция (пересоздаётся каждый рендер). Забираем нужные
  // права как примитивы, чтобы refresh/useEffect не уходили в цикл перезапросов.
  const canTenders = canView('tenders')
  // Права по направлениям (17.12.2026): уведомления о тендерах и проверке КП — только по направлениям, открытым роли («Права
  // доступа» → «Тендеры: …»). Строкой — чтобы refresh не пересоздавался на каждый рендер; пусто — тендерных уведомлений нет.
  const allowedDeptsKey = allowedTenderDepts(canView).join(',')
  const canTendersNotify = canTenders && allowedDeptsKey !== ''
  // «ВОРы и РД» — свой раздел прав, направлениями не режется (П4): с ним живые ВОР — как раньше. Без него и без разрешённых
  // направлений живых пунктов нет; при части направлений пункты отбираются по направлению тендера (refreshLive).
  const vorsRight = canView('vors')
  const liveDeptRestricted = !vorsRight && allowedDeptsKey.split(',').filter(Boolean).length < DEPARTMENT_KEYS.length
  const canContracts = canView('contracts')
  // task 433: задачи уведомляют конкретного человека, поэтому нужен его user_id.
  const canTasks = canView('tasks')
  // Изменения ВОР — снабжению: тем, кто правит расценку в «Тендерах на материалах».
  const canSupply = canEdit('tenders_materials')
  // Рукстрой и экономист объекта: тендеры и заявки своих объектов вместо работы отдела.
  const siteStaff = isSiteStaffRole(role)
  const canDocCheck = canView('doc_check_requests') || canEdit('doc_check_requests_create')
  const userId = user?.id || null
  const [baseNotifications, setNotifications] = useState([])
  // Предпросмотр роли ходит от реального администратора, поэтому отдельный
  // реестр EstiMat в нём не запрашиваем. В обычной роли проверяем охват ещё
  // раз при формировании ссылок, не доверяя одному лишь экрану.
  const liveAllowed = isLoggedIn && isEmployee && !previewActive && (canTendersNotify || vorsRight)
  const liveKey = JSON.stringify([userId, role, !!liveAllowed, [...scopedObjectIds].sort(), liveDeptRestricted ? allowedDeptsKey : '*'])
  const liveRequest = useRef(0), liveAbort = useRef(null)
  const [liveState, setLiveState] = useState(null)
  const refreshLive = useCallback(async () => {
    const n = ++liveRequest.current
    liveAbort.current?.abort()
    if (!liveAllowed) { setLiveState(null); return }
    const ac = new AbortController(); liveAbort.current = ac
    try {
      const loaded = await loadEstimatNotifications(estimat, ac.signal)
      const items = liveDeptRestricted ? await keepTenderDeptItems(loaded, allowedDeptsKey.split(',').filter(Boolean), loadTenderDepartments) : loaded
      if (!ac.signal.aborted && n === liveRequest.current) setLiveState({ key: liveKey, items:liveNotifications(items,scopedObjectIds) })
    } catch {
      // Старый сервер/нет схемы/отказ доступа — не ломаем остальные уведомления.
      if (!ac.signal.aborted && n === liveRequest.current) setLiveState({ key:liveKey,items:[] })
    }
  }, [liveAllowed,liveKey,scopedObjectIds,liveDeptRestricted,allowedDeptsKey])
  useEffect(() => () => { liveRequest.current++; liveAbort.current?.abort() }, [liveKey])
  const notifications = useMemo(() => [...baseNotifications, ...(liveAllowed && liveState?.key===liveKey ? liveState.items : [])]
    .sort((a,b)=>a.days-b.days), [baseNotifications,liveAllowed,liveState,liveKey])
  const [loading, setLoading] = useState(false)
  const [readSet, setReadSet] = useState(loadReadSet)

  const persistRead = useCallback((set) => {
    setReadSet(new Set(set))
    try { localStorage.setItem(READ_KEY, JSON.stringify([...set])) } catch { /* noop */ }
  }, [])

  const lastRefresh = useRef(0)
  const refresh = useCallback(async ({ quiet = false } = {}) => {
    refreshLive()
    if (!isLoggedIn || !isEmployee) {
      setNotifications([])
      return
    }
    lastRefresh.current = Date.now()
    if (!quiet) setLoading(true)
    try {
      const todayStr = toDateOnlyString(todayMidnight())
      const horizon = todayMidnight()
      horizon.setDate(horizon.getDate() + HORIZON_DAYS)
      const horizonStr = toDateOnlyString(horizon)
      const out = []

      // Тендеры и договоры независимы — грузим параллельно (быстрее старт приложения).
      let tendersQ = null
      const allowedDepts = allowedDeptsKey ? allowedDeptsKey.split(',') : []
      const recentSince = todayMidnight()
      recentSince.setDate(recentSince.getDate() - RECENT_DAYS)
      if (siteStaff) {
        // Тендеры своих объектов — все, кроме давно закрытых (их отбирает tenderStatusNotifications). Объектов нет —
        // «своих» тендеров тоже нет. Постранично: у нескольких объектов тендеров бывает больше 1000 за всё время.
        tendersQ = canTendersNotify && scopedObjectIds.length > 0
          ? fetchAllRows((from, to) => withDeptsFilter(db
            .from('tenders')
            .select('id, public_tender_number, work_description, status, department, tender_type, tender_end_date, updated_at, object_id, objects(name)')
            .is('deleted_at', null)
            .in('object_id', scopedObjectIds), allowedDepts)
            .order('updated_at', { ascending: false })
            .order('id', { ascending: true })
            .range(from, to))
            .then((data) => ({ data, error: null }), (error) => ({ data: null, error }))
          : null
      } else if (canTendersNotify) {
        tendersQ = withDeptsFilter(db
          .from('tenders')
          .select('id, public_tender_number, work_description, tender_end_date, status, object_id, objects(name)')
          .is('deleted_at', null)
          .not('tender_end_date', 'is', null)
          .gte('tender_end_date', todayStr)
          .lte('tender_end_date', horizonStr), allowedDepts)
          .order('tender_end_date', { ascending: true })
          .limit(1000)
        if (scopedObjectIds.length > 0) tendersQ = tendersQ.in('object_id', scopedObjectIds)
      }
      const contractsQ = canContracts && !siteStaff
        ? db
          .from('contracts')
          .select('id, contract_number, work_name, signed_date, status, objects(name)')
          .is('deleted_at', null)
          .not('signed_date', 'is', null)
          .gte('signed_date', todayStr)
          .lte('signed_date', horizonStr)
          .order('signed_date', { ascending: true })
          .limit(1000)
        : null

      // task 431: недавно завершённые проверки КП (approved/has_remarks) — уведомляем
      // ответственного по тендеру, чтобы он направил результат контрагенту.
      let kpReviewQ = null
      if (canTendersNotify && !siteStaff) {
        const reviewSince = todayMidnight()
        reviewSince.setDate(reviewSince.getDate() - REVIEW_LOOKBACK_DAYS)
        kpReviewQ = db
          .from('tender_proposal_files')
          .select('id, tender_id, review_status, review_note, reviewed_at, remarks_sent, remarks_send_required, summary_added, counterparties(name), tenders!inner(work_description, object_id, objects(name), responsible_contact:contacts!responsible_contact_id(full_name))')
          .eq('file_kind', 'commercial_proposal')
          .eq('review_required', true)
          .in('review_status', ['approved', 'has_remarks'])
          .gte('reviewed_at', reviewSince.toISOString())
          .order('reviewed_at', { ascending: false })
          .limit(1000)
        if (scopedObjectIds.length > 0) kpReviewQ = kpReviewQ.in('tenders.object_id', scopedObjectIds)
        if (allowedDepts.length < DEPARTMENT_KEYS.length) kpReviewQ = kpReviewQ.in('tenders.department', allowedDepts)
      }

      // task 433: мои задачи с приближающимся/прошедшим сроком и задачи, которые
      // ждут МОЕЙ приёмки (я — постановщик, исполнитель сдал работу). Два простых
      // запроса вместо одного с or(and(...)) — читаемее и надёжнее.
      const myTasksQ = canTasks && userId
        ? db
          .from('tasks')
          .select('id, title, status, due_date, objects(name)')
          .is('deleted_at', null)
          .eq('assignee_user_id', userId)
          .neq('status', 'done')
          .not('due_date', 'is', null)
          .lte('due_date', horizonStr)
          .order('due_date', { ascending: true })
          .limit(1000)
        : null
      const reviewTasksQ = canTasks && userId
        ? db
          .from('tasks')
          .select('id, title, status, due_date, updated_at, assignee_user_id, objects(name)')
          .is('deleted_at', null)
          .eq('created_by_user_id', userId)
          .eq('status', 'review')
          .order('updated_at', { ascending: false })
          .limit(1000)
        : null

      // Непросмотренные версии ВОР (миграция 20261029): таблицы нет — без них, остальное как раньше.
      // Постранично: шлюз отдаёт не больше 1000 строк, а с .limit(1000) по возрастанию id терялись бы как раз
      // самые свежие версии. Ошибка — тем же видом { data, error }, что у остальных запросов.
      const supplyQ = canSupply
        ? fetchAllRows((from, to) => db
          .from('tender_supply_revisions')
          .select('id, tender_id, estimate_name, kind, old_file_name, new_file_name, positions_after, added, removed, priced_removed, volume_changed, unit_changed, created_at')
          .is('reviewed_at', null)
          .order('id', { ascending: true })
          .range(from, to))
          .then((data) => ({ data, error: null }), (error) => ({ data: null, error }))
        : null

      // Заявки своих объектов (только рукстрою и экономисту объекта; решение пользователя 11.11.2026: «их заявка — это все
      // заявки объекта и статус по ним»), кто бы их ни подал. Объектов нет — «своих» заявок тоже нет. Заявки на заключение ДП с
      // 19.11.2026 — карточки той же доски («Заключение ДП»). Заявки на проверку ДП/ДС — `*`: колонки доски
      // (archived_at, миграция 20261113) есть не во всех базах. Постранично: у объекта их бывает больше 1000 за всё время.
      const pages = (build) => fetchAllRows(build)
        .then((data) => ({ data, error: null }), (error) => ({ data: null, error }))
      const docCheckQ = siteStaff && canDocCheck && scopedObjectIds.length > 0
        ? pages((from, to) => db
          .from('doc_check_requests')
          .select('*, objects(name), counterparties(name)')
          .in('object_id', scopedObjectIds)
          .is('deleted_at', null)
          .order('updated_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to))
        : null

      const [tendersRes, contractsRes, kpReviewRes, myTasksRes, reviewTasksRes, supplyRes, docCheckRes] = await Promise.all([
        tendersQ || EMPTY,
        contractsQ || EMPTY,
        kpReviewQ || EMPTY,
        myTasksQ || EMPTY,
        reviewTasksQ || EMPTY,
        supplyQ || EMPTY,
        docCheckQ || EMPTY,
      ])
      if (tendersRes.error) throw tendersRes.error
      if (contractsRes.error) throw contractsRes.error

      if (siteStaff) {
        out.push(...tenderStatusNotifications(tendersRes.data, { since: recentSince }))
        for (const [res, build, what] of [
          [docCheckRes, docCheckNotifications, 'Заявки на проверку ДП/ДС'],
        ]) {
          // Сбой одного источника (нет миграции, шлюз не пустил) не гасит остальные уведомления.
          if (!res.error) out.push(...build(res.data, { since: recentSince }))
          else console.warn(`${what} не загружены${missingSchema(res.error) ? ' (миграция?)' : ''}:`, res.error.message)
        }
      }

      // Тендеры — по tender_end_date. Окно [сегодня, сегодня+5]. У рукстроя и экономиста объекта — статусы выше.
      for (const t of siteStaff ? [] : tendersRes.data || []) {
        if (TENDER_DONE.has(t.status)) continue
        const days = daysUntil(t.tender_end_date)
        if (days < 0 || days > HORIZON_DAYS) continue
        out.push({
          kind: 'tender',
          id: t.id,
          key: `tender:${t.id}`,
          objectName: t.objects?.name || 'Тендер',
          subtitle: t.work_description || '',
          badge: t.public_tender_number != null ? `№${t.public_tender_number}` : null,
          date: t.tender_end_date,
          days,
          to: `/tenders/${t.id}`,
        })
      }

      // Договоры — по signed_date (планируемая дата подписания). Окно [сегодня, +5].
      for (const c of contractsRes.data || []) {
        if (CONTRACT_DONE.has(c.status)) continue
        const days = daysUntil(c.signed_date)
        if (days < 0 || days > HORIZON_DAYS) continue
        out.push({
          kind: 'contract',
          id: c.id,
          key: `contract:${c.id}`,
          objectName: c.objects?.name || 'Договор',
          // Показываем выполняемые работы (как у тендеров), номер договора — бейджем.
          subtitle: c.work_name || (c.contract_number ? `№ ${c.contract_number}` : '№ не присвоен'),
          badge: c.contract_number ? `№ ${c.contract_number}` : null,
          date: c.signed_date,
          days,
          to: `/contracts/${c.id}`,
        })
      }

      // task 431: проверки КП. Query best-effort — если миграция 20260802 ещё не
      // применена (нет review-полей), просто пропускаем, не ломая остальные уведомления.
      if (kpReviewRes.error) {
        console.warn('Проверки КП не загружены (миграция 20260802?):', kpReviewRes.error.message)
      } else {
        for (const f of kpReviewRes.data || []) {
          // Задача по замечаниям закрыта, когда сделано всё, что требует ветка:
          // при отправке подрядчику это две параллельные задачи (сводная +
          // отправка), без отправки — только сводная. Тогда напоминание снимаем.
          const sendBranch = f.remarks_send_required !== false
          const remarksDone = sendBranch ? (f.remarks_sent && f.summary_added) : f.summary_added
          if (f.review_status === 'has_remarks' && remarksDone) continue
          const t = f.tenders
          // Подветка «без отправки подрядчику» (миграция 20260826) — звать
          // «направьте контрагенту» там нечего, замечания остаются внутри.
          const statusLabel = f.review_status === 'has_remarks'
            ? (f.remarks_send_required === false
              ? 'есть замечания — без отправки подрядчику'
              : 'есть замечания — направить подрядчику')
            : 'проверено, замечаний нет'
          out.push({
            kind: 'kp_review',
            id: f.id,
            key: `kp_review:${f.id}:${f.review_status}`,
            objectName: t?.objects?.name || 'Тендер',
            subtitle: `${f.counterparties?.name || 'Контрагент'} — ${statusLabel}`,
            responsible: t?.responsible_contact?.full_name || '',
            note: f.review_status === 'has_remarks' ? (f.review_note || '') : '',
            reviewStatus: f.review_status,
            badge: null,
            date: f.reviewed_at,
            days: 0,
            to: `/tenders/${f.tender_id}`,
          })
        }
      }

      // task 433: задачи. Запросы best-effort — если миграция 20260818 ещё не
      // применена, просто пропускаем, не ломая остальные уведомления.
      if (myTasksRes.error || reviewTasksRes.error) {
        console.warn('Задачи не загружены (миграция 20260818?):',
          (myTasksRes.error || reviewTasksRes.error).message)
      } else {
        for (const t of myTasksRes.data || []) {
          // Просроченные НЕ отбрасываем (в отличие от тендеров/договоров):
          // для задачи просрочка — главный повод напомнить.
          const days = daysUntil(t.due_date)
          if (days > HORIZON_DAYS) continue
          out.push({
            kind: 'task',
            id: t.id,
            key: `task:${t.id}:due`,
            objectName: t.title,
            subtitle: t.objects?.name || '',
            badge: null,
            date: t.due_date,
            days,
            to: `/tasks?task=${t.id}`,
          })
        }
        for (const t of reviewTasksRes.data || []) {
          out.push({
            kind: 'task',
            id: t.id,
            key: `task:${t.id}:review`,
            objectName: t.title,
            subtitle: 'Исполнитель сдал работу — нужна ваша приёмка',
            taskReview: true,
            badge: null,
            date: t.updated_at,
            days: 0,
            to: `/tasks?task=${t.id}`,
          })
        }
      }

      // Изменения ВОР — одно уведомление на тендер; ключ — с номером последней версии: новое изменение снова
      // непрочитано. Номер и объект — из тендера (порциями: длинный .in() не проходит шлюз).
      if (supplyRes.error) {
        console.warn('Изменения ВОР не загружены (миграция 20261029?):', supplyRes.error.message)
      } else if (supplyRes.data?.length) {
        const byTender = new Map()
        for (const r of supplyRes.data) {
          if (!byTender.has(r.tender_id)) byTender.set(r.tender_id, [])
          byTender.get(r.tender_id).push(r)
        }
        const tenders = new Map()
        for (const chunk of chunkList([...byTender.keys()])) {
          let q = db.from('tenders').select('id, public_tender_number, work_description, object_id, objects(name)').in('id', chunk).is('deleted_at', null)
          if (scopedObjectIds.length > 0) q = q.in('object_id', scopedObjectIds)
          const { data } = await q
          for (const t of data || []) tenders.set(t.id, t)
        }
        for (const [tenderId, revs] of byTender) {
          const t = tenders.get(tenderId)
          if (!t) continue
          const last = revs[revs.length - 1]
          const docs = [...new Set(revs.map((r) => `«${r.estimate_name}»`))].join(', ')
          out.push({
            kind: 'supply_vor',
            id: tenderId,
            key: `supply_vor:${tenderId}:${last.id}`,
            objectName: t.objects?.name || 'Тендер',
            subtitle: revs.length === 1 ? `ВОР ${docs}: ${revisionTitle(last)}` : `ВОР ${docs}: изменений ${revs.length}, последнее — ${revisionTitle(last)}`,
            badge: t.public_tender_number != null ? `№${t.public_tender_number}` : null,
            date: last.created_at,
            days: 0,
            to: `/tenders/materials/${tenderId}/pricing`,
          })
        }
      }

      // Самые срочные (просроченные и «сегодня») — вверху. Проверки КП (days=0)
      // остаются в порядке добавления (по дате проверки, свежие сверху).
      out.sort((a, b) => a.days - b.days)
      setNotifications(out)
    } catch (err) {
      console.error('Ошибка загрузки уведомлений:', err.message)
      setNotifications([])
    } finally {
      setLoading(false)
    }
  }, [isLoggedIn, isEmployee, canTendersNotify, allowedDeptsKey, canContracts, canTasks, canSupply, siteStaff, canDocCheck, userId, scopedObjectIds, refreshLive])

  useEffect(() => { refresh() }, [refresh])

  // Вернулись на вкладку — тихо перечитываем: статус тендера или заявки могли сменить, пока страница была открыта.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastRefresh.current < RETURN_REFRESH_MS) return
      refresh({ quiet: true })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  // Синхронизация «прочитано» между вкладками: если в другой вкладке отметили
  // уведомления прочитанными, подхватываем актуальный набор — иначе в этой вкладке
  // они продолжали бы показываться непрочитанными (и «возвращались» бы при действиях).
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === READ_KEY) setReadSet(loadReadSet())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const unreadCount = useMemo(
    () => notifications.filter(n => !readSet.has(n.key)).length,
    [notifications, readSet]
  )

  const markRead = useCallback((key) => {
    if (readSet.has(key)) return
    const s = new Set(readSet)
    s.add(key)
    persistRead(s)
  }, [readSet, persistRead])

  const markAllRead = useCallback(() => {
    const s = new Set(readSet)
    notifications.forEach(n => s.add(n.key))
    persistRead(s)
  }, [notifications, readSet, persistRead])

  const isRead = useCallback((key) => readSet.has(key), [readSet])

  const value = useMemo(
    () => ({ notifications, unreadCount, loading, refresh, markRead, markAllRead, isRead, siteStaff }),
    [notifications, unreadCount, loading, refresh, markRead, markAllRead, isRead, siteStaff]
  )

  return (
    <NotificationsContext.Provider value={value}>
      {children}
    </NotificationsContext.Provider>
  )
}

// Безопасный дефолт вне провайдера (например, на страницах авторизации).
export function useNotifications() {
  const ctx = useContext(NotificationsContext)
  if (!ctx) {
    return {
      notifications: [], unreadCount: 0, loading: false,
      refresh: () => {}, markRead: () => {}, markAllRead: () => {}, isRead: () => false, siteStaff: false,
    }
  }
  return ctx
}
