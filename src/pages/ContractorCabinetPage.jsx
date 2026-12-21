import { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../api'
import { loadCurrentEstimateItems, replaceTenderProposal } from '../services/tenderEstimate'
import { useRole } from '../contexts/RoleContext'
import { downloadS3File } from '../components/FileDownload'
import { releaseTransformFor } from '../utils/estimatReleaseView'
import S3DocumentPreview from '../components/S3DocumentPreview'
import IconTile from '../components/IconTile'
import { IconHardHat, IconChevronDown } from '../components/icons/TenderHubIcons'
import { IconSearch, IconMail } from '../components/icons/ToolbarIcons'
import { TenderNumCell, TenderObjectCell, TenderDescCell, TenderDeadlineCell, ResponsibleCell, TenderOpenCell } from '../components/tender-registry'
import { ContactChip } from '../shared/ui/contact-chip'
import {
  loadCabinetTenders, loadCabinetTendersPreview, loadOrgCard, loadOrgCardPreview, requestParticipation, setParticipationStatus, TENDER_OPEN_STATUS,
  VOR_CATEGORIES, loadCompanyAnswers, setCabinetPreview, loadPreviewAccount, loadTenderFiles,
} from '../services/contractorBids'
import { isWorkbookFileName } from '../utils/vorFiles'
import { phoneHref, TENDER_MAILBOX } from '../utils/siteContacts'
import { copyToClipboard } from '../utils/clipboard'
import { formatDateRange } from '../utils/dateRange'
import '../components/Tenders.css'
import '../components/TendersRegistryPolish.css'
import '../styles/fonts.css'
import '../styles/workUi.css'
import './ContractorCabinetPage.css'

// Код расценки — заранее, пока читается список тендеров (ContractorCabinetPage, эффект ниже): открытый тендер не ждёт его отдельно.
const loadBidWorkspace = () => import('../components/contractor/BidWorkspace')
const BidWorkspace = lazy(loadBidWorkspace)
const ContractorCompanyTab = lazy(() => import('../components/contractor/ContractorCompanyTab'))

// Кабинет подрядчика: идущие тендеры и своя компания.
//
// Решения пользователя 03.11.2026: раздела договоров нет; список — как реестр «Тендеры — Основное строительство» (те же стили
// .tenders-page.ui-work.tp-dense), без того, что подрядчику видеть нельзя: участников и КП, ВОРов и РД, плана затрат, тендера на
// материалы, сводной КП, примечаний. Тендер открывается кнопкой «Перейти к тендеру» (адрес ?tender=<id>, назад — кнопкой
// браузера): его документы, расценка и анкета. Решение «истории участия нет — только тендеры, по которым идёт приём» отменено
// 18.12.2026: завершённые тендеры с итогом (вкладки «Открытые / Завершённые», кто и что видит) — отдельным этапом волны; пока
// реестр показывает только идущие (isCurrentTender).
//
// Шапки и вкладок у страницы нет (решения пользователя 04.12.2026 и волны 18.12.2026): название организации (подписи «Кабинет
// подрядчика» над ним нет — решение 04.12.2026 отменено), «Тендеры» (без счётчика), «Моя компания» и «Выйти» — в боковой панели
// каркаса (components/ContractorLayout.jsx, Sidebar contractorMode); пункта «Профиль» нет — решение 04.12.2026 «ведёт в „Мою
// компанию“» отменено 18.12.2026, долг «Профиль подрядчика отдельно от „Моей компании“» остаётся отложенным; номер на сайте — во
// вкладке «Моя компания». Раздел — в адресе: ?tab=company — «Моя компания», иначе тендеры; ?tender=<id> — открытый тендер.
// Реестр (решение 18.12.2026, превью П1) — семь столбцов: №, Объект (адрес всегда второй строкой, без «Показать адрес»),
// Описание работ (до трёх строк), Ваше участие, Приём КП («до дд.мм.гггг», срок работ не показывается), Ответственный инженер
// (имя и телефон) и кнопка «Перейти к тендеру» в одну строку. Ячейки и сетка — общие, src/components/tender-registry (их же
// берёт /public/tenders); сортировка по любому столбцу, кроме кнопки; «Участвую» — переключатель (role="switch"); поиск ищет по №,
// объекту, адресу и описанию. Над таблицей — заголовок и справа чип с общей почтой тендерного отдела (письмо и «Скопировать»,
// shared/ui/contact-chip): он остаётся и тогда, когда тендеров нет. Тендерный пакет — в окне тендера. Плашка «Идёт тендерная
// процедура» — только в шапке открытого тендера: в реестре только идущие тендеры, в строке она одинакова у всех.
//
// Тендеры (миграция 20261102): открытые — как на /public/tenders — и те, где организация участник или подала заявку
// (bid_contractor_tenders); функция отдаёт и прошлые, страница их отбрасывает (isCurrentTender). Расценивать на сайте может
// участник или подавший заявку; участником делает инженер. Без миграции — как раньше: только приглашения.
//
// Организация берётся из user_roles.counterparty_id (RoleContext), а не из выбора на форме входа. Доступ к данным ограничен
// политиками БД (миграции 20260913/20260914) — интерфейс не «прячет чужое», его просто не отдают. Сведения о тендерах и
// организации — функциями с перечнем полей (миграция 20261201): правило по строкам колонки не ограничивает.
//
// Подрядчик, зарегистрировавшийся на сайте (contractorInfo.selfRegistered, миграции 20261203 и 20261204): только тендеры, расценка
// и своя компания. Сметы, загрузки КП и общего списка файлов нет — сервер их не отдаёт, интерфейс их и не запрашивает; файлы ВОР
// для расценки он скачивает отдельным маршрутом (решение пользователя 05.11.2026, миграция 20261226).
//
// Решения пользователя 05.11.2026: идёт ли тендер — по статусу, а не по сроку (срок прошёл, а статус тот же — тендер идёт, без красного);
// тендеры, от которых организация отказалась, в кабинете не показываются (вернуть участие можно через отдел).
//
// Просмотр от имени подрядчика (previewActive): запросы идут под администратором, у него нет организации, и функции кабинета
// отказывают. Поэтому те же сведения читаются из таблиц. Решение пользователя 25.11.2026: кабинет в просмотре — 1 в 1 как у
// подрядчика (раньше цены, анкета, просьба о ценах снабжения и «Отказаться» были только для чтения): всё можно нажать и заполнить,
// но записи идут в черновик просмотра в памяти страницы, а не в базу (setCabinetPreview, services/contractorBids.js). Сведения
// учётки («Моя компания») и вид кабинета учётки с регистрации — по учётке организации (loadPreviewAccount).
//
// Окно тендера (прежний вид, до экрана на две вкладки — решение 18.12.2026, отмена решения 08.12.2026 о четырёх вкладках): РД —
// раскрывающимся списком; шаблона КП нет. Решение 11.11.2026 «файлы ВОР — только в „Расценке“» отменено 18.12.2026: файлы ВОР —
// и в тендерном пакете (скачивание), и в «Отправке КП»; пока окно работает по-старому. Решение 24.11.2026: расценка на сайте —
// основной путь, по каждой ведомости сразу, как только есть доступ к тендеру; файл с ценами — загрузить, чтобы расценить разом, и
// скачать (BidWorkspace). Без расценки в кабинете (база раньше 20261102) — всё как было: ВОР в документах и прежний шаблон КП.

const PARTICIPATION_LABEL = {
  request_sent: 'Приглашение отправлено',
  proposal_provided: 'КП загружено',
  accepted_for_work: 'Принято в работу',
}
const PARTICIPATION_CLASS = {
  request_sent: 'is-wait',
  proposal_provided: 'is-done',
  accepted_for_work: 'is-done',
}

// Доступ организации к тендеру (bid_access): участник, заявка с сайта или ничего.
const ACCESS_LABEL = {
  invited: 'Участник',
  accepted: 'Участник',
  pending: 'Заявка на рассмотрении',
  rejected: 'Заявка отклонена',
}
const ACCESS_CLASS = { invited: 'is-done', accepted: 'is-done', pending: 'is-wait', rejected: 'is-off' }
const CAN_PRICE = new Set(['invited', 'pending', 'accepted'])

// Строка bid_contractor_tenders → вид тендера кабинета (как прежние приглашения).
const fromCabinetRow = (r) => ({
  id: r.id,
  public_tender_number: r.public_tender_number,
  work_description: r.work_description,
  status: r.tender_status,
  tender_start_date: r.tender_start_date,
  tender_end_date: r.tender_end_date,
  start_date: r.start_date,
  end_date: r.end_date,
  tender_package_link: r.tender_package_link,
  objects: { name: r.object_name, address: r.object_address },
  responsible_name: r.responsible_name,
  responsible_phone: r.responsible_phone,
  participationStatus: r.invite_status,
  access: r.access,
  isOpen: r.is_open,
  pricedCount: r.priced_count,
  pricedTotal: r.priced_total == null ? 0 : Number(r.priced_total),
})
const isHttp = (url) => /^https?:\/\//i.test(String(url || '').trim())
// Без функции кабинета (база раньше миграции) признака нет — по статусу тендера.
const isCurrentTender = (t) => t.isOpen ?? t.status === TENDER_OPEN_STATUS
const isDeclined = (t) => t.participationStatus === 'declined'
const STATUS_LABEL = 'Идёт тендерная процедура'
// Прежний путь (шаблон КП, база раньше 20261102): загрузку КП черновик просмотра не повторяет.
const PREVIEW_NOTE = 'Просмотр от имени подрядчика: КП не загружается.'

// Плашка участия в строке реестра и в шапке тендера.
function participationChip(tender, bidsEnabled) {
  if (!bidsEnabled) {
    return tender.participationStatus
      ? { label: PARTICIPATION_LABEL[tender.participationStatus] || tender.participationStatus, cls: PARTICIPATION_CLASS[tender.participationStatus] || '' }
      : null
  }
  return tender.access ? { label: ACCESS_LABEL[tender.access], cls: ACCESS_CLASS[tender.access] || '' } : null
}

// Поиск реестра: №, объект, адрес, описание — как у сотрудника.
const tenderSearchText = (t) => [t.public_tender_number, t.objects?.name, t.objects?.address, t.work_description]
  .map((v) => String(v ?? '').toLowerCase().replace(/ё/g, 'е')).join(' ')
// Порядок «Ваше участие»: сначала те, кто участвует, затем заявки, затем те, кто не участвует (порядок плашек реестра).
const ACCESS_RANK = { invited: 0, accepted: 0, pending: 1, rejected: 2 }
const INVITE_RANK = { accepted_for_work: 0, proposal_provided: 1, request_sent: 2 }
const participationRank = (t, bidsEnabled) => (bidsEnabled ? ACCESS_RANK[t.access] : INVITE_RANK[t.participationStatus]) ?? 3
// Значение столбца для сортировки реестра.
const SORTERS = {
  public_tender_number: (t) => t.public_tender_number,
  object: (t) => t.objects?.name,
  work_description: (t) => t.work_description,
  participation: (t, bidsEnabled) => participationRank(t, bidsEnabled),
  tender_end_date: (t) => t.tender_end_date,
  responsible_name: (t) => t.responsible_name,
}
const COLLATOR = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })
const compareValues = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : COLLATOR.compare(String(a), String(b)))
const isEmptyValue = (v) => v == null || v === ''

// Документы тендера: пакет — списком; Excel-файлы ВОР — своей группой, только если расценки в кабинете нет (иначе они в «Расценке»);
// всё остальное (РД, PDF из «ВОР и РД») — «Рабочая документация», свёрнута.
const isVorWorkbook = (d) => VOR_CATEGORIES.includes(d.doc_category) && isWorkbookFileName(d.file_name)
function docGroups(docs, vorInPricing) {
  const groups = [
    { key: 'tender_package', label: 'Тендерный пакет', docs: [] },
    { key: 'vor', label: 'Ведомость объёмов работ', docs: [] },
    { key: 'rd', label: 'Рабочая документация', docs: [], collapsed: true },
  ]
  for (const d of docs) {
    if (isVorWorkbook(d)) { if (!vorInPricing) groups[1].docs.push(d); continue }
    groups[(d.doc_category || 'tender_package') === 'tender_package' ? 0 : 2].docs.push(d)
  }
  return groups.filter((g) => g.docs.length)
}

function formatDateTime(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.toLocaleDateString('ru-RU')}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
}
function formatBytes(n) {
  if (!n && n !== 0) return ''
  if (n < 1024) return `${n} Б`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} КБ`
  return `${(n / 1024 / 1024).toFixed(1)} МБ`
}
// Сколько дней осталось до даты (отрицательное — просрочено).
function daysLeft(dateStr) {
  if (!dateStr) return null
  const end = new Date(dateStr)
  if (Number.isNaN(end.getTime())) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  end.setHours(0, 0, 0, 0)
  return Math.round((end - today) / 86400000)
}

function ContractorCabinetPage() {
  const { contractorInfo, isContractor, previewActive = false } = useRole()
  const [searchParams, setSearchParams] = useSearchParams()

  const selfRegistered = contractorInfo?.selfRegistered === true
  // Раздел — в адресе: его переключает боковая панель (?tab=company — «Моя компания»), по умолчанию — тендеры.
  const tab = searchParams.get('tab') === 'company' ? 'company' : 'tenders'
  // Открытый тендер — в адресе: кнопка «назад» браузера возвращает к реестру, ссылку можно открыть в новой вкладке.
  const activeTenderId = tab === 'tenders' ? searchParams.get('tender') : null

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  // Тендеры
  const [invitations, setInvitations] = useState([])
  const [estimateItems, setEstimateItems] = useState([])
  const [tenderDocs, setTenderDocs] = useState([])
  const [tenderBusy, setTenderBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadNote, setUploadNote] = useState(null)   // { kind: 'ok'|'warn', text }

  // Реестр: переключатель «Участвую», поиск, сортировка (адрес всегда второй строкой — раскрывать нечего).
  const [onlyMine, setOnlyMine] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [sort, setSort] = useState({ key: 'public_tender_number', dir: 'asc' })

  const [previewDoc, setPreviewDoc] = useState(null)

  const cpId = contractorInfo?.id || null
  // Черновик просмотра: включается сразу при отрисовке (действия дочерних компонентов идут раньше эффектов страницы). Снимает его
  // RoleContext, когда просмотр заканчивается, — не очистка страницы: прощальная запись цен BidWorkspace идёт позже неё.
  setCabinetPreview(previewActive ? cpId : null)
  // Учётка организации в просмотре: { contact_name, contact_phone, contact_email, selfRegistered } | null.
  const [previewAccount, setPreviewAccount] = useState(null)
  // Учётка с регистрации на сайте: без файлов тендера и «Отказаться». В просмотре — как у учётки организации.
  const selfView = selfRegistered || (previewActive && previewAccount?.selfRegistered === true)
  const [bidsEnabled, setBidsEnabled] = useState(false)
  const [joining, setJoining] = useState(false)
  // Сведения о компании нужны вкладке «Моя компания» и расценке. undefined — ещё читаются.
  const [orgCard, setOrgCard] = useState(undefined)
  const [orgCardError, setOrgCardError] = useState('')

  useEffect(() => {
    let cancelled = false
    setOrgCard(undefined)
    setOrgCardError('')
    setPreviewAccount(null)
    // В просмотре сведения учётки (ФИО, телефон, почта входа) — учётки организации: как contractor_org_card у подрядчика.
    const previewCard = async () => {
      if (!cpId) return null
      const [row, account] = await Promise.all([
        loadOrgCardPreview(cpId),
        loadPreviewAccount(cpId).catch((e) => { console.error('Учётка организации:', e); return null }),
      ])
      if (!cancelled) setPreviewAccount(account)
      return row ? { ...row, contact_name: account?.contact_name ?? null, contact_phone: account?.contact_phone ?? null, contact_email: account?.contact_email ?? null } : null
    }
    ;(previewActive ? previewCard() : loadOrgCard())
      .then((row) => { if (!cancelled) setOrgCard(row) })
      .catch((e) => { if (!cancelled) { setOrgCard(null); setOrgCardError(e.message || String(e)) } })
    return () => { cancelled = true }
  }, [cpId, previewActive])

  // Ответы организации на поля анкеты о компании (миграция 20270115): общие для «Моей компании» и анкеты каждого тендера.
  // undefined — читаются; null — таблицы ещё нет (анкета — каждый тендер отдельно, как раньше); иначе { id поля: { label, value } }.
  const [companyAnswers, setCompanyAnswers] = useState(undefined)
  useEffect(() => {
    let cancelled = false
    setCompanyAnswers(undefined)
    loadCompanyAnswers(cpId)
      .then((row) => { if (!cancelled) setCompanyAnswers(row ? (row.answers || {}) : null) })
      .catch((e) => { console.error('Ответы о компании:', e); if (!cancelled) setCompanyAnswers(null) })
    return () => { cancelled = true }
  }, [cpId])

  // Тендеры кабинета: открытые + свои (миграция 20261102), без неё — только приглашения.
  const loadTenderList = useCallback(async () => {
    if (previewActive) return { list: (await loadCabinetTendersPreview(cpId)).map(fromCabinetRow), bids: true }
    try {
      const rows = await loadCabinetTenders()
      if (rows) return { list: rows.map(fromCabinetRow), bids: true }
    } catch (err) {
      if (err?.code !== '42501' || selfRegistered) throw err
    }
    const { data, error } = await db
      .from('tender_counterparties')
      .select('tender_id, status, tenders(id, public_tender_number, work_description, status, tender_start_date, tender_end_date, start_date, end_date, objects(name, address))')
      .eq('counterparty_id', cpId)
    if (error) throw error
    const list = (data || [])
      .filter(p => p.tenders)
      .map(p => ({ ...p.tenders, participationStatus: p.status, access: 'invited' }))
      .sort((a, b) => (b.tender_end_date || '').localeCompare(a.tender_end_date || ''))
    return { list, bids: false }
  }, [cpId, selfRegistered, previewActive])

  // ── Загрузка: идущие тендеры организации; прошлые в кабинете не показываются ──
  const loadAll = useCallback(async () => {
    if (!cpId) { setLoading(false); return }
    setLoading(true)
    setLoadError('')
    try {
      const tenderList = await loadTenderList()
      setBidsEnabled(tenderList.bids)
      setInvitations(tenderList.list.filter((t) => isCurrentTender(t) && !isDeclined(t)))
    } catch (err) {
      console.error('Кабинет подрядчика:', err)
      setLoadError(err.message || 'Не удалось загрузить данные кабинета.')
    } finally {
      setLoading(false)
    }
  }, [cpId, loadTenderList])

  useEffect(() => { loadAll() }, [loadAll])
  // Код расценки — вместе со списком тендеров, а не после него: иначе открытый тендер ждал бы ещё и загрузку кода. Сбой здесь молчит:
  // при открытии тендера код запрашивается снова (lazy выше).
  useEffect(() => { if (tab === 'tenders' && cpId) loadBidWorkspace().catch(() => {}) }, [tab, cpId])
  // Итог загрузки КП относится к открытому тендеру.
  useEffect(() => { setUploadNote(null) }, [activeTenderId])

  // ── Выбранный тендер: смета, документы, дата загрузки КП ──────────────────
  const activeTender = useMemo(
    () => invitations.find(t => t.id === activeTenderId) || null,
    [invitations, activeTenderId])

  // Файлы и смета — только тендера, к которому у организации есть доступ (участник или заявка). Смета вкладки «ВОР» нужна только прежнему
  // пути (база без расценки на сайте: шаблон и загрузка КП) — при расценке на сайте её не читаем (BidWorkspace берёт позиции из ВОР).
  const activeAccess = activeTender?.access || null
  const loadTenderDetails = useCallback(async () => {
    if (selfView || !activeTenderId || !cpId || !activeAccess || activeAccess === 'rejected') { setEstimateItems([]); setTenderDocs([]); return }
    setTenderBusy(true)
    try {
      // Список файлов — тот же запрос, что у расценки (BidWorkspace): сервис отдаёт обоим один ответ.
      const [items, docs, lastProposal] = await Promise.all([
        bidsEnabled ? [] : loadCurrentEstimateItems(activeTenderId),
        loadTenderFiles(activeTenderId, cpId).catch((e) => { console.error('Документы тендера:', e); return [] }),
        db
          .from('tender_counterparty_proposals')
          .select('created_at')
          .eq('tender_id', activeTenderId)
          .eq('counterparty_id', cpId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ])
      setEstimateItems(items || [])
      setTenderDocs(docs || [])
      setInvitations(prev => prev.map(t => t.id === activeTenderId
        ? { ...t, uploadedAt: lastProposal?.data?.created_at || null }
        : t))
    } catch (err) {
      console.error('Загрузка тендера:', err)
    } finally {
      setTenderBusy(false)
    }
  }, [activeTenderId, cpId, activeAccess, selfView, bidsEnabled])

  useEffect(() => { loadTenderDetails() }, [loadTenderDetails])

  // ── Действия ──────────────────────────────────────────────────────────────
  const pricedItems = useMemo(() => estimateItems.filter(i => !i.is_section), [estimateItems])

  // Шаблон КП (прежний путь, база раньше 20261102): библиотека Excel и разбор шаблона — по требованию, кабинет их не грузит.
  const handleDownloadTemplate = async () => {
    if (!activeTender || estimateItems.length === 0) return
    const [XLSX, { buildProposalWorkbook }] = await Promise.all([import('xlsx'), import('../utils/contractorProposal')])
    const { workbook, fileName } = buildProposalWorkbook(estimateItems, {
      tenderName: activeTender.objects?.name || `Тендер ${activeTender.public_tender_number || ''}`.trim(),
      counterpartyName: contractorInfo?.name || '',
    })
    XLSX.writeFile(workbook, fileName)
  }

  const handleDownloadDoc = async (doc) => {
    try {
      await downloadS3File(doc.s3_key, doc.file_name, releaseTransformFor(doc))
    } catch (err) {
      alert('Не удалось скачать файл: ' + (err.message || err))
    }
  }

  const handleUploadProposal = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    // Просмотр от имени подрядчика: запись шла бы от администратора и заменила бы настоящее КП организации.
    if (!file || !activeTender || !cpId || previewActive) return
    setUploading(true)
    setUploadNote(null)
    try {
      const [buffer, XLSX, { matchProposalRows }] = await Promise.all([file.arrayBuffer(), import('xlsx'), import('../utils/contractorProposal')])
      const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' })
      const sheet = workbook.Sheets[workbook.SheetNames[0]]
      const excelData = XLSX.utils.sheet_to_json(sheet, { header: 1 })

      const { rows, skippedAmbiguous, notTemplate, invalidAnchors, incompleteBasis } = matchProposalRows(excelData, estimateItems)

      if (invalidAnchors) {
        setUploadNote({ kind: 'warn', text: 'В файле есть ID позиций не из текущих ВОР. Скачайте шаблон заново; прежнее КП не изменено.' })
        return
      }
      if (incompleteBasis) {
        setUploadNote({ kind: 'warn', text: 'В шаблоне не все позиции текущих ВОР. Скачайте новый полный шаблон; прежнее КП не изменено.' })
        return
      }
      // Заполненный файл ВОР сюда не подходит (другие столбцы): цены разъехались бы, а прежнее КП было бы уже стёрто.
      if (notTemplate || (rows.length > 0 && !rows.some((r) => r.total_unit_price > 0))) {
        setUploadNote({
          kind: 'warn',
          text: notTemplate
            ? 'Это не шаблон КП. Заполненный файл ВОР загружайте кнопкой «Цены из файла» в разделе «Расценка» — или заполните шаблон с этой страницы.'
            : 'В файле нет цен. Заполните столбцы с ценами и загрузите файл ещё раз; прежнее предложение не изменилось.',
        })
        return
      }
      if (rows.length === 0) {
        setUploadNote({
          kind: 'warn',
          text: skippedAmbiguous > 0
            ? 'В файле нет служебного столбца «ID (не изменять)», а в тендере несколько ВОРов — определить позиции невозможно. Скачайте шаблон на этой странице и заполните его.'
            : 'В файле не нашлось ни одной позиции из ВОР этого тендера. Заполните шаблон, скачанный на этой странице.',
        })
        return
      }

      // Прежний кабинет Supabase: атомарно заменяем своё КП на все
      // текущие ВОР, история не меняется. На Яндексе этот путь не открыт.
      const saved = await replaceTenderProposal({ tenderId: activeTender.id, counterpartyId: cpId, estimateItems, records: rows })

      // Статус участия — значение ENUM tender_counterparty_status.
      if (saved.legacy) await setParticipationStatus(activeTender.id, cpId, 'proposal_provided')
        .catch((statusError) => console.error('Статус участия:', statusError.message))

      setUploadNote({
        kind: skippedAmbiguous > 0 ? 'warn' : 'ok',
        text: skippedAmbiguous > 0
          ? `Загружено позиций: ${rows.length}. Пропущено строк: ${skippedAmbiguous} — их не удалось привязать к позициям ВОР.`
          : `Коммерческое предложение принято: ${rows.length} позиций.`,
      })
      await loadAll()
      await loadTenderDetails()
    } catch (err) {
      console.error('Загрузка КП:', err)
      setUploadNote({
        kind: 'warn',
        text: err?.code === '42501'
          ? 'Не удалось загрузить КП: приём предложений по этому тендеру закрыт.'
          : 'Не удалось загрузить КП: ' + (err.message || err),
      })
    } finally {
      setUploading(false)
    }
  }

  const handleDecline = async () => {
    if (!activeTender || !cpId) return
    if (!window.confirm('Отказаться от участия в этом тендере? Отметку увидит отдел сопровождения подрядчиков, а тендер пропадёт из кабинета. Вернуть участие можно через отдел.')) return
    try {
      await setParticipationStatus(activeTender.id, cpId, 'declined')
      setSearchParams({}, { replace: true })
      await loadAll()
    } catch (err) {
      alert('Не удалось изменить статус: ' + (err.message || err))
    }
  }

  // Участвовать в открытом тендере: заявка с сайта (инженер решит, сделать ли участником), расценка — сразу.
  const handleJoin = async () => {
    if (!activeTender || joining) return
    setJoining(true)
    try {
      const access = await requestParticipation(activeTender.id)
      setInvitations(prev => prev.map(t => (t.id === activeTender.id ? { ...t, access } : t)))
    } catch (err) {
      alert('Не удалось подать заявку: ' + (err.message || err))
    } finally {
      setJoining(false)
    }
  }

  // Сводка расценки из рабочего места — в карточку списка без перечитывания.
  const handleBidSummary = useCallback(({ priced, total }) => {
    setInvitations(prev => prev.map(t => (t.id === activeTenderId && (t.pricedCount !== priced || t.pricedTotal !== total)
      ? { ...t, pricedCount: priced, pricedTotal: total } : t)))
  }, [activeTenderId])

  const tenderNumbers = useMemo(() => new Map(invitations.map(t => [t.id, t.public_tender_number])), [invitations])

  const mineCount = useMemo(() => invitations.filter(t => t.access || t.participationStatus).length, [invitations])
  const registryRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase().replace(/ё/g, 'е')
    const rows = invitations.filter(t => (!onlyMine || t.access || t.participationStatus) && (!q || tenderSearchText(t).includes(q)))
    const value = SORTERS[sort.key]
    const sign = sort.dir === 'asc' ? 1 : -1
    // Пустое значение — в конце при любом направлении; равные — по номеру тендера, затем по id (порядок не зависит от загрузки).
    return [...rows].sort((a, b) => {
      const av = value(a, bidsEnabled)
      const bv = value(b, bidsEnabled)
      const aEmpty = isEmptyValue(av)
      if (aEmpty !== isEmptyValue(bv)) return aEmpty ? 1 : -1
      const primary = aEmpty ? 0 : sign * compareValues(av, bv)
      return primary || (a.public_tender_number ?? 0) - (b.public_tender_number ?? 0) || String(a.id).localeCompare(String(b.id))
    })
  }, [invitations, onlyMine, searchQuery, sort, bidsEnabled])

  const toggleSort = (key) => setSort(prev => ({ key, dir: prev.key === key && prev.dir === 'asc' ? 'desc' : 'asc' }))
  const sortIndicator = (key) => (sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : '')
  const tenderHref = (id) => `?tender=${encodeURIComponent(id)}`
  // Заголовок сортируемого столбца: нажатие в любом месте ячейки, а с клавиатуры — кнопка внутри (её нажатие всплывает к ячейке).
  const sortableTh = (key, label, title, className = '') => {
    const active = sort.key === key
    return (
      <th
        className={`sortable-th${active ? ' is-sorted' : ''}${className ? ` ${className}` : ''}`}
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
        onClick={() => toggleSort(key)}
        title={`${title}. Нажмите для сортировки`}
      >
        <button type="button" className="cab-sort-btn">
          {label}<span aria-hidden="true">{sortIndicator(key)}</span>
        </button>
      </th>
    )
  }

  if (!isContractor) return null

  // Расценка в кабинете есть — файлы ВОР только там, второй раз в документах не показываются.
  const vorInPricing = bidsEnabled && !!activeTender?.access
  const shownDocGroups = docGroups(tenderDocs, vorInPricing)

  const deadline = daysLeft(activeTender?.tender_end_date)
  const activeChip = activeTender ? participationChip(activeTender, bidsEnabled) : null

  return (
    <div className="cab-page">
      {loading ? (
        <div className="cab-state">Загрузка…</div>
      ) : loadError ? (
        <div className="cab-state cab-state-error">{loadError}</div>
      ) : tab === 'company' ? (
        <Suspense fallback={<div className="cab-state">Загрузка…</div>}>
          <ContractorCompanyTab card={orgCard} error={orgCardError} preview={previewActive}
            companyAnswers={companyAnswers} onCompanyAnswers={setCompanyAnswers} />
        </Suspense>
      ) : activeTenderId ? (
        <main className="cab-main cab-tender">
          <Link to="/contractor" className="cab-back">← Все тендеры</Link>
          {!activeTender ? (
            <div className="cab-state">Этот тендер недоступен: приём предложений по нему закрыт или ваша организация отказалась от участия.</div>
          ) : (
                <>
                  <div className="cab-head-block">
                    <div className="cab-head-top">
                      <span className="cab-card-num">
                        {activeTender.public_tender_number ? `Тендер № ${activeTender.public_tender_number}` : 'Тендер'}
                      </span>
                      <span className="cab-chip is-accent">{STATUS_LABEL}</span>
                      {activeChip && <span className={`cab-chip ${activeChip.cls}`}>{activeChip.label}</span>}
                      {isHttp(activeTender.tender_package_link) && (
                        <a className="cab-btn cab-package-btn" href={activeTender.tender_package_link.trim()} target="_blank" rel="noopener noreferrer">
                          Тендерный пакет
                        </a>
                      )}
                    </div>
                    <h2>{activeTender.objects?.name || 'Объект не указан'}</h2>
                    <p className="cab-work">{activeTender.work_description}</p>
                    <div className="cab-facts">
                      <span><b>Приём КП:</b> {formatDateRange(activeTender.tender_start_date, activeTender.tender_end_date) || '—'}</span>
                      {deadline != null && deadline >= 0 && (
                        <span className={deadline <= 3 ? 'cab-soon' : undefined}>Осталось дней: {deadline}</span>
                      )}
                      {activeTender.objects?.address && <span><b>Адрес:</b> {activeTender.objects.address}</span>}
                      {activeTender.responsible_name && (
                        <span>
                          <b>Ответственный:</b> {activeTender.responsible_name}
                          {activeTender.responsible_phone && (
                            <>, {phoneHref(activeTender.responsible_phone)
                              ? <a href={phoneHref(activeTender.responsible_phone)}>{activeTender.responsible_phone}</a>
                              : activeTender.responsible_phone}</>
                          )}
                        </span>
                      )}
                      {activeTender.uploadedAt && <span><b>КП загружено:</b> {formatDateTime(activeTender.uploadedAt)}</span>}
                    </div>
                  </div>

                  {/* Участие: открытый тендер без заявки — «Участвовать»; заявка — что дальше. */}
                  {bidsEnabled && !activeTender.access && (
                    <section className="cab-section cab-join">
                      <div className="cab-step-text">
                        <b>Хотите участвовать?</b>
                        <span>
                          Откроются файлы ВОР для расценки. Отдел увидит вашу организацию и решит, включить ли её в участники тендера.
                        </span>
                      </div>
                      <button type="button" className={`cab-btn cab-btn-primary${joining ? ' is-busy' : ''}`} disabled={joining} onClick={handleJoin}>
                        {joining ? 'Подаём заявку…' : 'Участвовать и расценить'}
                      </button>
                    </section>
                  )}
                  {bidsEnabled && activeTender.access === 'pending' && (
                    <div className="cab-note is-ok">
                      Заявка подана: отдел решит, включить ли вашу организацию в участники. Расценивать можно уже сейчас —
                      расценку отдел видит сразу.
                    </div>
                  )}
                  {bidsEnabled && activeTender.access === 'rejected' && (
                    <div className="cab-note is-warn">
                      Отдел не включил вашу организацию в участники этого тендера. Ваша расценка сохранена, менять её нельзя.
                    </div>
                  )}

                  {/* Документы тендера: пакет и РД (свёрнута); ВОР — в «Расценке» */}
                  {!selfView && activeTender.access && activeTender.access !== 'rejected' && (tenderDocs.length === 0 || shownDocGroups.length > 0) && (
                  <section className="cab-section">
                    <h3>Документы тендера</h3>
                    {tenderBusy && tenderDocs.length === 0 ? (
                      <p className="cab-muted">Загрузка…</p>
                    ) : tenderDocs.length === 0 ? (
                      <p className="cab-muted">Документы ещё не опубликованы.</p>
                    ) : (
                      shownDocGroups.map((g) => {
                        const list = (
                          <ul className="cab-docs">
                            {g.docs.map(d => {
                              const mime = (d.mime_type || '').toLowerCase()
                              const canPreview = mime === 'application/pdf' || mime.startsWith('image/')
                              return (
                                <li key={d.id} className="cab-doc">
                                  <span className="cab-doc-name" title={d.file_name}>{d.file_name}</span>
                                  <span className="cab-doc-meta">{formatBytes(d.size_bytes)}</span>
                                  {canPreview && (
                                    <button type="button" className="cab-doc-btn" onClick={() => setPreviewDoc(d)}>Открыть</button>
                                  )}
                                  <button type="button" className="cab-doc-btn" onClick={() => handleDownloadDoc(d)}>Скачать</button>
                                </li>
                              )
                            })}
                          </ul>
                        )
                        return g.collapsed ? (
                          <details key={g.key} className="cab-docs-group cab-docs-fold">
                            <summary className="cab-docs-title">
                              <IconChevronDown size={14} />
                              {g.label}
                              <span className="cab-docs-count">{g.docs.length}</span>
                            </summary>
                            {list}
                          </details>
                        ) : (
                          <div key={g.key} className="cab-docs-group">
                            <div className="cab-docs-title">{g.label}</div>
                            {list}
                          </div>
                        )
                      })
                    )}
                  </section>
                  )}

                  {/* Расценка ВОР на сайте */}
                  {bidsEnabled && activeTender.access && (
                    <section className="cab-section">
                      <h3>Расценка</h3>
                      <Suspense fallback={<p className="cab-muted">Загрузка расценки…</p>}>
                        <BidWorkspace
                          key={activeTender.id}
                          tender={{ ...activeTender, object_name: activeTender.objects?.name }}
                          canEdit={CAN_PRICE.has(activeTender.access)}
                          previewCounterpartyId={previewActive ? cpId : null}
                          counterpartyName={contractorInfo?.name || ''}
                          counterpartyId={cpId}
                          tenderNumbers={tenderNumbers}
                          onSummary={handleBidSummary}
                          serverOnly={selfRegistered}
                          companyCard={orgCardError ? null : orgCard}
                          companyAnswers={companyAnswers}
                          onCompanyAnswers={setCompanyAnswers}
                        />
                      </Suspense>
                    </section>
                  )}

                  {/* Подача КП по шаблону — прежний путь: смета во вкладке «ВОР» карточки (в новых тендерах её нет), только без расценки в
                      кабинете (база раньше 20261102). С ней шаблона нет (решение пользователя 11.11.2026): подрядчик заполняет сам файл ВОР. */}
                  {!bidsEnabled && activeTender.access === 'invited' && (
                  <section className="cab-section">
                    <h3>Коммерческое предложение по шаблону</h3>
                    {pricedItems.length === 0 ? (
                      <p className="cab-muted">Смета тендера ещё не опубликована — шаблон появится позже.</p>
                    ) : (
                      <>
                        <div className="cab-kp-row">
                          <div className="cab-step-text">
                            <b>Загрузите заполненный шаблон</b>
                            <span>Excel со сметой тендера — {pricedItems.length} позиций: заполните два столбца с ценами. Повторная загрузка полностью заменяет предыдущее предложение.</span>
                          </div>
                          <div className="cab-kp-actions">
                            <button type="button" className="cab-btn-small" onClick={handleDownloadTemplate}>Скачать шаблон</button>
                            <label className={`cab-btn${uploading ? ' is-busy' : ''}`} title={previewActive ? PREVIEW_NOTE : undefined}>
                              {uploading ? 'Загрузка…' : 'Загрузить КП'}
                              <input type="file" accept=".xlsx,.xls" hidden disabled={uploading || previewActive} onChange={handleUploadProposal} />
                            </label>
                          </div>
                        </div>
                        {uploadNote && (
                          <div className={`cab-note ${uploadNote.kind === 'ok' ? 'is-ok' : 'is-warn'}`}>{uploadNote.text}</div>
                        )}
                        <p className="cab-hint">
                          Не меняйте порядок столбцов и не удаляйте служебный столбец «ID (не изменять)» —
                          по нему цены возвращаются на свои позиции.
                        </p>
                      </>
                    )}
                  </section>
                  )}

                  {/* Состав сметы — первые позиции, чтобы понять объём работ. Только без расценки на сайте:
                      с ней тот же ВОР целиком — во вкладке «Структура КП» (лист «КП» файла ВОР), второй показ был дублем. */}
                  {!bidsEnabled && pricedItems.length > 0 && (
                    <section className="cab-section">
                      <h3>Состав работ</h3>
                      <div className="cab-table-wrap">
                        <table className="cab-table">
                          <thead>
                            <tr><th>№</th><th>Наименование</th><th>Ед.</th><th className="num">Объём</th></tr>
                          </thead>
                          <tbody>
                            {pricedItems.slice(0, 15).map(i => (
                              <tr key={i.id}>
                                <td>{i.row_number}</td>
                                <td>{i.cost_name}</td>
                                <td>{i.unit || '—'}</td>
                                <td className="num">{i.work_volume ?? '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {pricedItems.length > 15 && (
                        <p className="cab-muted">…и ещё {pricedItems.length - 15} позиций — полный список в шаблоне.</p>
                      )}
                    </section>
                  )}

                  {!selfView && activeTender.access === 'invited' && activeTender.participationStatus && (
                    <div className="cab-decline">
                      <button type="button" className="cab-btn cab-btn-ghost" onClick={handleDecline}>
                        Отказаться от участия
                      </button>
                    </div>
                  )}
                </>
          )}
        </main>
      ) : (
        <div className="tenders-page ui-work tp-dense cab-registry">
          <div className="page-header page-header-tenders hdr-tone--sky cab-head">
            <h2>
              <IconTile tone="sky" className="page-icon-tile"><IconHardHat size={17} /></IconTile>
              Открытые тендеры
            </h2>
            {/* Почта тендерного отдела — всегда, и когда тендеров нет: подрядчику есть куда написать. */}
            <div className="cab-head-contact">
              <ContactChip
                align="end"
                label="Связь с тендерным отделом"
                value={TENDER_MAILBOX}
                href={`mailto:${TENDER_MAILBOX}`}
                icon={<IconMail size={16} />}
                copyAriaLabel={`Скопировать адрес ${TENDER_MAILBOX}`}
                copy={copyToClipboard}
              />
            </div>
          </div>
          {invitations.length === 0 ? (
            <div className="cab-state">
              {bidsEnabled
                ? 'Открытых тендеров сейчас нет. Как только отдел объявит тендер, он появится здесь.'
                : 'Приглашений в тендеры пока нет. Как только вас пригласят, тендер появится здесь.'}
            </div>
          ) : (
            <>
              <div className="tp-filters">
                <div className="tenders-search-wrap ui-search">
                  <IconSearch />
                  <input
                    type="search"
                    className="tp-search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="№, объект, адрес, описание"
                    aria-label="Поиск по номеру тендера, объекту, адресу и описанию работ"
                  />
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={onlyMine}
                  aria-label="Участвую"
                  title={mineCount > 0 ? `Тендеров с вашим участием: ${mineCount}` : undefined}
                  className="cab-switch"
                  onClick={() => setOnlyMine((prev) => !prev)}
                >
                  <span className="cab-switch-track" aria-hidden="true" />
                  Участвую
                  {mineCount > 0 && <span className="cab-switch-count">{mineCount}</span>}
                </button>
                <span className="cab-shown">Показано {registryRows.length} из {invitations.length}</span>
              </div>
              <div className="table-container">
                <table className="data-table tenders-registry tp-grid rg-grid">
                  <colgroup>
                    <col className="rg-c-num" />
                    <col className="rg-c-object" />
                    <col className="rg-c-desc" />
                    <col className="rg-c-status" />
                    <col className="rg-c-deadline" />
                    <col className="rg-c-resp" />
                    <col className="rg-c-open" />
                  </colgroup>
                  <thead>
                    <tr>
                      {sortableTh('public_tender_number', '№', 'Номер тендера', 'cab-th-num')}
                      {sortableTh('object', 'Объект', 'Объект')}
                      {sortableTh('work_description', 'Описание работ', 'Описание работ')}
                      {sortableTh('participation', 'Ваше участие', 'Ваше участие')}
                      {sortableTh('tender_end_date', 'Приём КП', 'Приём предложений')}
                      {sortableTh('responsible_name', 'Ответственный инженер', 'Ответственный инженер по тендеру')}
                      <th><span className="ui-sr-only">Открыть</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {registryRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="no-data">
                          {searchQuery.trim() ? 'По запросу ничего не найдено.' : 'Вы пока не участвуете в открытых тендерах.'}
                        </td>
                      </tr>
                    ) : registryRows.map(t => {
                      const left = daysLeft(t.tender_end_date)
                      const chip = participationChip(t, bidsEnabled)
                      const number = t.public_tender_number ?? '—'
                      return (
                        <tr key={t.id}>
                          <TenderNumCell number={t.public_tender_number} />
                          <TenderObjectCell name={t.objects?.name} address={t.objects?.address} />
                          <TenderDescCell text={t.work_description} textClassName="rg-desc" />
                          <td data-label="Ваше участие">
                            {chip
                              ? <span className={`cab-chip ${chip.cls}`}>{chip.label}</span>
                              : <span className="cab-muted">Не участвуете</span>}
                            {t.pricedCount > 0 && <div className="cab-priced">расценено {t.pricedCount}</div>}
                          </td>
                          <TenderDeadlineCell date={t.tender_end_date} remaining={left != null && left >= 0 && left <= 3 ? left : null} />
                          <ResponsibleCell name={t.responsible_name} phone={t.responsible_phone} />
                          <TenderOpenCell to={tenderHref(t.id)} ariaLabel={`Открыть тендер № ${number}`} />
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {previewDoc && <S3DocumentPreview doc={previewDoc} onClose={() => setPreviewDoc(null)} />}
    </div>
  )
}

export default ContractorCabinetPage
