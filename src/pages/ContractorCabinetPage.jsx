import { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../api'
import { useRole } from '../contexts/RoleContext'
import IconTile from '../components/IconTile'
import { IconHardHat } from '../components/icons/TenderHubIcons'
import { IconSearch, IconMail } from '../components/icons/ToolbarIcons'
import { TenderNumCell, TenderObjectCell, TenderDescCell, TenderDeadlineCell, ResponsibleCell, TenderOpenCell } from '../components/tender-registry'
import { ContactChip } from '../shared/ui/contact-chip'
import { LoadingState } from '../shared/ui/loading-state'
import {
  loadCabinetTenders, loadCabinetTendersPreview, loadOrgCard, loadOrgCardPreview, loadCompanyAnswers, setCabinetPreview, loadPreviewAccount,
} from '../services/contractorBids'
import useCabinetTenderResults from '../hooks/useCabinetTenderResults'
import { splitCabinetTenders, resultRank, resultScope } from '../utils/cabinetTenderList'
// Подпись итога завершённого тендера — та же, что у плашки в шапке экрана тендера (модель среза, без экрана).
import { resultChip, canEditOffer } from './contractor-tender/model/contractorTenderModel'
import { TENDER_MAILBOX } from '../utils/siteContacts'
import { contractsVisible } from '../utils/contractorContractsAccess'
import { copyToClipboard } from '../utils/clipboard'
import '../components/Tenders.css'
import '../components/TendersRegistryPolish.css'
import '../styles/fonts.css'
import '../styles/workUi.css'
import './ContractorCabinetPage.css'

// Экран тендера — отдельным куском кода: реестру он не нужен. Код грузится заранее, пока читается список (эффект ниже): открытый тендер
// не ждёт его отдельно.
const loadTenderScreen = () => import('./contractor-tender')
const ContractorTenderScreen = lazy(loadTenderScreen)
const ContractorCompanyTab = lazy(() => import('../components/contractor/ContractorCompanyTab'))
// Раздел «Договоры» (бета) — отдельным куском: подрядчику его код не загружается.
const ContractorContracts = lazy(() => import('./contractor-contracts'))

// Кабинет подрядчика: тендеры (вкладки «Открытые» и «Завершённые») и своя компания.
//
// Раздел «Договоры» (?tab=contracts, pages/contractor-contracts) — бета: только в просмотре администратора
// (utils/contractorContractsAccess.js); у подрядчика его нет, и такой адрес открывает тендеры.
//
// Решения пользователя 03.11.2026: у подрядчика раздела договоров нет; список — как реестр «Тендеры — Основное строительство» (те же стили
// .tenders-page.ui-work.tp-dense), без того, что подрядчику видеть нельзя: участников и КП, ВОРов и РД, плана затрат, тендера на
// материалы, сводной КП, примечаний. Тендер открывается кнопкой «Перейти к тендеру» (адрес ?tender=<id>, назад — кнопкой
// браузера или «Тендеры» в пути экрана). Решение «истории участия нет — только тендеры, по которым идёт приём» отменено 18.12.2026:
// завершённые тендеры с итогом — вкладка «Завершённые» реестра и прямая ссылка (см. «Тендеры» ниже).
//
// Шапки и вкладок у страницы нет (решения пользователя 04.12.2026 и волны 18.12.2026): название организации (подписи «Кабинет
// подрядчика» над ним нет — решение 04.12.2026 отменено), «Тендеры» (без счётчика), «Моя компания» и «Выйти» — в боковой панели
// каркаса (components/ContractorLayout.jsx, Sidebar contractorMode); пункта «Профиль» нет — решение 04.12.2026 «ведёт в „Мою
// компанию“» отменено 18.12.2026, долг «Профиль подрядчика отдельно от „Моей компании“» остаётся отложенным; номер на сайте — во
// вкладке «Моя компания». Раздел — в адресе: ?tab=company — «Моя компания», иначе тендеры; ?tender=<id> — тендер; ?list=done — вкладка
// «Завершённые» реестра; ?tab=company&from=<id> — «Моя компания» из тендера: анкета этого тендера и возврат к нему (24.12.2026 № 9).
// Реестр (решение 18.12.2026, превью П1) — семь столбцов: №, Объект (адрес всегда второй строкой, без «Показать адрес»),
// Описание работ (до трёх строк), Ваше участие, Приём КП («до дд.мм.гггг», срок работ не показывается), Ответственный инженер
// (имя и телефон) и кнопка «Перейти к тендеру» в одну строку. Ячейки и сетка — общие, src/components/tender-registry (их же
// берёт /public/tenders); сортировка по любому столбцу, кроме кнопки; «Участвую» — переключатель (role="switch", только у открытых);
// поиск ищет по №, объекту, адресу и описанию. Над таблицей — заголовок и справа чип с общей почтой тендерного отдела (письмо и
// «Скопировать», shared/ui/contact-chip): он остаётся и тогда, когда тендеров нет. Под ним — вкладки «Открытые / Завершённые» с
// числами (как в реестре сотрудника; подрядчику с регистрации вкладок нет). Тендерный пакет — на экране тендера.
//
// Тендеры (миграция 20261102): открытые — как на /public/tenders — и те, где организация участник или подала заявку
// (bid_contractor_tenders); функция отдаёт и прошлые, правила вкладок — src/utils/cabinetTenderList.js (решение В6, 18.12.2026):
//   • «Открытые» — идёт приём КП, без тендеров, от которых организация отказалась (решение 05.11.2026: вернуть участие можно через отдел);
//   • «Завершённые» — «Подведение итогов», «Завершен», «Перезапуск» и доступ организации (участник или заявка, в том числе отказавшаяся
//     и отклонённая); в «Ваше участие» — итог (bid_tender_result через useCabinetTenderResults: по запросу на видимую строку, не толпой).
//     «Приостановка» и «Подготовка ВОР» не показываются нигде, и по прямой ссылке тоже;
//   • завершённый тендер открывается по прямой ссылке и из реестра, расценка в нём — только чтение (экран тендера).
// Расценивать на сайте может участник или подавший заявку; участником делает инженер. Без миграции — как раньше: только приглашения
// (список из таблиц); шаблон КП этого пути (база раньше 20261102) экран тендера не поддерживает и страница не восстанавливает.
//
// Организация берётся из user_roles.counterparty_id (RoleContext), а не из выбора на форме входа. Доступ к данным ограничен
// политиками БД (миграции 20260913/20260914) — интерфейс не «прячет чужое», его просто не отдают. Сведения о тендерах и
// организации — функциями с перечнем полей (миграция 20261201): правило по строкам колонки не ограничивает.
//
// Подрядчик, зарегистрировавшийся на сайте (contractorInfo.selfRegistered, миграции 20261203 и 20261204): только идущие тендеры, расценка
// и своя компания. Сметы, загрузок КП и общего списка файлов нет — сервер их не отдаёт, интерфейс их и не запрашивает; файлы ВОР
// для расценки он скачивает отдельным маршрутом (решение пользователя 05.11.2026, миграция 20261226); завершённых тендеров и итога нет.
//
// Просмотр от имени подрядчика (previewActive): запросы идут под администратором, у него нет организации, и функции кабинета
// отказывают. Поэтому те же сведения читаются из таблиц. Решение пользователя 25.11.2026: кабинет в просмотре — 1 в 1 как у
// подрядчика (раньше цены, анкета, просьба о ценах снабжения и «Отказаться» были только для чтения): всё можно нажать и заполнить,
// но записи идут в черновик просмотра в памяти страницы, а не в базу (setCabinetPreview, services/contractorBids.js). Просмотр — по
// учётке, а не по организации (волна 18.12.2026): администратор выбирает учётку организации (окно «Права доступа», RoleContext:
// previewAccountId), и страница сначала читает её (loadPreviewAccount) — признак «с регистрации» применяется до чтения реестра, а
// её идентификатор уходит в итог (bid_tender_result(p_tender, p_account)). Выбранную учётку прочитать не удалось — только сообщение
// («откройте просмотр заново»), без перехода на организацию. Учётка не выбрана (у организации их нет) — просмотр по организации, как
// раньше, но итог не спрашивается: «Тендер завершён». Сведения учётки («Моя компания») и вид кабинета учётки с регистрации — по этой учётке.
//
// Экран тендера (src/pages/contractor-tender, решение 18.12.2026: две вкладки «Тендерный пакет» и «Отправка КП», отмена решения
// 08.12.2026 о четырёх вкладках): страница передаёт ему тендер, организацию и данные «Моей компании», а изменения получает назад
// (onTenderChange, onSummary, onDeclined). Решение 11.11.2026 «файлы ВОР — только в „Расценке“» отменено: файлы ВОР — и в тендерном
// пакете (скачивание), и в «Отправке КП». Решение 24.11.2026: расценка на сайте — основной путь, по каждой ведомости сразу, как
// только есть доступ к тендеру; файл с ценами — загрузить, чтобы расценить разом, и скачать (BidWorkspace).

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

// Доступ организации к тендеру (bid_access): участник, заявка с сайта или ничего. Заявку на рассмотрении подрядчик видит как
// «Участник» (решение владельца 24.12.2026 № 2).
const ACCESS_LABEL = {
  invited: 'Участник',
  accepted: 'Участник',
  pending: 'Участник',
  rejected: 'Отклонена',
}
const ACCESS_CLASS = { invited: 'is-done', accepted: 'is-done', pending: 'is-done', rejected: 'is-off' }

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

// Плашка участия в строке реестра.
function participationChip(tender, bidsEnabled) {
  if (!bidsEnabled) {
    return tender.participationStatus
      ? { label: PARTICIPATION_LABEL[tender.participationStatus] || tender.participationStatus, cls: PARTICIPATION_CLASS[tender.participationStatus] || '' }
      : null
  }
  return tender.access ? { label: ACCESS_LABEL[tender.access], cls: ACCESS_CLASS[tender.access] || '' } : null
}

// «Ваше участие» у завершённого тендера — итог: плашка (победил, второе место, итоги подводятся) или приглушённый текст («Тендер
// перезапущен», «Тендер завершён»), под ней — пояснение (на сколько победитель дешевле, часть работ). result: undefined — читается;
// null — итога нет (функции нет в базе, нет права на итог, сбой) → «Тендер завершён».
const RESULT_CHIP_CLASS = { win: 'is-win', place: 'is-place', wait: 'is-wait' }
function ResultCell({ result }) {
  if (result === undefined) return <td data-label="Ваше участие"><span className="cab-muted">Загрузка итога…</span></td>
  const chip = resultChip(result)
  const cls = RESULT_CHIP_CLASS[chip.tone]
  return (
    <td data-label="Ваше участие">
      {cls ? <span className={`cab-chip ${cls}`}>{chip.label}</span> : <span className="cab-muted">{chip.label}</span>}
      {chip.note && <div className="cab-result-sub">{chip.note}</div>}
    </td>
  )
}

// Поиск реестра: №, объект, адрес, описание — как у сотрудника.
const tenderSearchText = (t) => [t.public_tender_number, t.objects?.name, t.objects?.address, t.work_description]
  .map((v) => String(v ?? '').toLowerCase().replace(/ё/g, 'е')).join(' ')
// Порядок «Ваше участие» у открытых: участники и заявки вместе, затем отклонённые и те, кто не участвует (порядок плашек реестра);
// у завершённых — по итогу (победил, второе место, итоги подводятся, перезапуск, прочее).
const ACCESS_RANK = { invited: 0, accepted: 0, pending: 0, rejected: 2 }
const INVITE_RANK = { accepted_for_work: 0, proposal_provided: 1, request_sent: 2 }
const participationRank = (t, bidsEnabled) => (bidsEnabled ? ACCESS_RANK[t.access] : INVITE_RANK[t.participationStatus]) ?? 3
// Значение столбца для сортировки реестра. ctx: { bidsEnabled, done (вкладка «Завершённые»), resultOf (итог строки) }.
const SORTERS = {
  public_tender_number: (t) => t.public_tender_number,
  object: (t) => t.objects?.name,
  work_description: (t) => t.work_description,
  participation: (t, ctx) => (ctx.done ? resultRank(ctx.resultOf(t)) : participationRank(t, ctx.bidsEnabled)),
  tender_end_date: (t) => t.tender_end_date,
  responsible_name: (t) => t.responsible_name,
}
const COLLATOR = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })
const compareValues = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : COLLATOR.compare(String(a), String(b)))
const isEmptyValue = (v) => v == null || v === ''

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
  const { contractorInfo, isContractor, previewActive = false, previewAccountId = null } = useRole()
  const [searchParams, setSearchParams] = useSearchParams()

  const selfRegistered = contractorInfo?.selfRegistered === true
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  // Все строки кабинета (открытые и прошлые); что из них показывать — splitCabinetTenders. listVersion растёт при каждом перечитывании
  // реестра: прочитанные итоги относятся к прежнему списку и читаются заново.
  const [allTenders, setAllTenders] = useState([])
  const [listVersion, setListVersion] = useState(0)

  // Реестр: переключатель «Участвую», поиск, сортировка (адрес всегда второй строкой — раскрывать нечего).
  const [onlyMine, setOnlyMine] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [sort, setSort] = useState({ key: 'public_tender_number', dir: 'asc' })

  const cpId = contractorInfo?.id || null
  // Черновик просмотра: включается сразу при отрисовке (действия дочерних компонентов идут раньше эффектов страницы). Снимает его
  // RoleContext, когда просмотр заканчивается, — не очистка страницы: прощальная запись цен BidWorkspace идёт позже неё.
  setCabinetPreview(previewActive ? cpId : null)
  // Учётка организации в просмотре: { id, contact_name, contact_phone, contact_email, selfRegistered } | null (учёток нет); undefined —
  // ещё читается (список и сведения ждут её: правило учётки применяется до чтения реестра). Вне просмотра — null.
  const [previewAccount, setPreviewAccount] = useState(previewActive ? undefined : null)
  const [previewAccountError, setPreviewAccountError] = useState('')
  // Учётка с регистрации на сайте: без файлов тендера, «Отказаться» и завершённых тендеров. В просмотре — как у выбранной учётки.
  const selfView = selfRegistered || (previewActive && previewAccount?.selfRegistered === true)
  // Раздел — в адресе: его переключает боковая панель (?tab=company — «Моя компания», ?tab=contracts — «Договоры», если раздел
  // виден), по умолчанию — тендеры. Пока учётка просмотра читается, она ещё не «с регистрации» — раздел ждёт её (ниже).
  const requestedTab = searchParams.get('tab')
  const tab = requestedTab === 'company' ? 'company'
    : requestedTab === 'contracts' && contractsVisible({ previewActive, selfRegistered: selfView }) ? 'contracts' : 'tenders'
  // Открытый тендер — в адресе: кнопка «назад» браузера возвращает к реестру, ссылку можно открыть в новой вкладке.
  const activeTenderId = tab === 'tenders' ? searchParams.get('tender') : null
  // Из какого тендера пришли в «Мою компанию». Отдельный параметр: ?tender= в этом разделе ничего не значит.
  const fromTenderId = tab === 'company' ? searchParams.get('from') : null
  // Учётка, от имени которой читается итог: только выбранная администратором. Просмотр по организации (учётка не выбрана — у организации их
  // нет или администратор её не выбирал) итога не спрашивает: «первая учётка» — не та, от чьего имени смотрят. У подрядчика — пусто, итог
  // читается по его сессии.
  const effectiveAccountId = previewActive ? (previewAccountId || null) : null
  const [bidsEnabled, setBidsEnabled] = useState(false)
  // Сведения о компании нужны вкладке «Моя компания» и расценке. undefined — ещё читаются.
  const [orgCard, setOrgCard] = useState(undefined)
  const [orgCardError, setOrgCardError] = useState('')
  const [orgCardTry, setOrgCardTry] = useState(0)
  const [orgCardReading, setOrgCardReading] = useState(false)

  useEffect(() => {
    if (!previewActive || !cpId) { setPreviewAccount(null); setPreviewAccountError(''); return undefined }
    let cancelled = false
    setPreviewAccount(undefined)
    setPreviewAccountError('')
    loadPreviewAccount(cpId, previewAccountId)
      .then((account) => { if (!cancelled) setPreviewAccount(account) })
      .catch((e) => {
        if (cancelled) return
        // Выбрана конкретная учётка, а прочитать её не удалось (её уже нет, сбой чтения): молча перейти на «организацию» значило бы показать
        // больше, чем видит учётка, — только сообщение. Учётка не выбрана — просмотр по организации, сбой чтения сведений не мешает.
        if (previewAccountId) {
          if (e?.code !== 'ACCOUNT_NOT_FOUND') console.error('Учётка организации:', e)
          setPreviewAccountError(e?.code === 'ACCOUNT_NOT_FOUND'
            ? `${e.message}. Откройте просмотр заново.`
            : 'Не удалось прочитать учётку — откройте просмотр заново.')
        } else console.error('Учётка организации:', e)
        setPreviewAccount(null)
      })
    return () => { cancelled = true }
  }, [cpId, previewActive, previewAccountId])

  // Прочитанное сбрасывается только когда читать начинают чужие сведения, но не по «Повторить»: отметка сбоя держится до нового
  // ответа, иначе поля анкеты размонтировались бы вместе с набранным и ещё не записанным. То же — с ответами о компании ниже.
  useEffect(() => { setOrgCard(undefined); setOrgCardError('') }, [cpId, previewActive, previewAccount])

  useEffect(() => {
    if (previewActive && previewAccount === undefined) return undefined
    let cancelled = false
    setOrgCardReading(true)
    // В просмотре сведения учётки (ФИО, телефон, почта входа) — учётки организации: как contractor_org_card у подрядчика.
    const previewCard = async () => {
      if (!cpId) return null
      const row = await loadOrgCardPreview(cpId)
      return row ? { ...row, contact_name: previewAccount?.contact_name ?? null, contact_phone: previewAccount?.contact_phone ?? null, contact_email: previewAccount?.contact_email ?? null } : null
    }
    ;(previewActive ? previewCard() : loadOrgCard())
      .then((row) => { if (!cancelled) { setOrgCard(row); setOrgCardError(''); setOrgCardReading(false) } })
      .catch((e) => { if (!cancelled) { setOrgCard(null); setOrgCardError(e.message || String(e)); setOrgCardReading(false) } })
    return () => { cancelled = true }
  }, [cpId, previewActive, previewAccount, orgCardTry])

  // Ответы организации на поля анкеты о компании (миграция 20270115): общие для «Моей компании» и анкеты каждого тендера.
  // undefined — читаются (или не прочитались — companyAnswersFailed); null — таблицы ещё нет (анкета — каждый тендер отдельно, как раньше);
  // иначе { id поля: { label, value } }.
  const [companyAnswers, setCompanyAnswers] = useState(undefined)
  const [companyAnswersFailed, setCompanyAnswersFailed] = useState(false)
  const [companyAnswersTry, setCompanyAnswersTry] = useState(0)
  const [companyAnswersReading, setCompanyAnswersReading] = useState(false)
  useEffect(() => { setCompanyAnswers(undefined); setCompanyAnswersFailed(false) }, [cpId])
  useEffect(() => {
    let cancelled = false
    setCompanyAnswersReading(true)
    loadCompanyAnswers(cpId)
      .then((row) => {
        if (cancelled) return
        setCompanyAnswers(row ? (row.answers || {}) : null)
        setCompanyAnswersFailed(false)
        setCompanyAnswersReading(false)
      })
      .catch((e) => {
        console.error('Ответы о компании:', e)
        if (!cancelled) { setCompanyAnswersFailed(true); setCompanyAnswersReading(false) }
      })
    return () => { cancelled = true }
  }, [cpId, companyAnswersTry])

  // «Повторить» читает заново всё, что не прочиталось: при обрыве связи обычно не читаются оба.
  const retryCompany = useCallback(() => {
    if (orgCardError) setOrgCardTry((n) => n + 1)
    if (companyAnswersFailed) setCompanyAnswersTry((n) => n + 1)
  }, [orgCardError, companyAnswersFailed])
  // Повтор уже идёт: кнопка «Повторить» ждёт ответа.
  const companyRetrying = (!!orgCardError && orgCardReading) || (companyAnswersFailed && companyAnswersReading)
  // Расценке — сведения или отметка сбоя с повтором: «не прочиталось» — не то же, что «пусто» (BidWorkspace).
  const bidCard = useMemo(
    () => (orgCardError ? { loadFailed: true, retry: retryCompany, retrying: companyRetrying } : orgCard),
    [orgCard, orgCardError, retryCompany, companyRetrying])
  const bidAnswers = useMemo(
    () => (companyAnswersFailed ? { loadFailed: true, retry: retryCompany, retrying: companyRetrying } : companyAnswers),
    [companyAnswers, companyAnswersFailed, retryCompany, companyRetrying])

  // Тендеры кабинета: открытые + свои (миграция 20261102), без неё — только приглашения.
  const loadTenderList = useCallback(async () => {
    if (previewActive) {
      const rows = await loadCabinetTendersPreview(cpId, { selfRegistered: previewAccount?.selfRegistered === true })
      return { list: rows.map(fromCabinetRow), bids: true }
    }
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
  }, [cpId, selfRegistered, previewActive, previewAccount])

  // ── Загрузка: все строки кабинета; на вкладки их делит splitCabinetTenders ──
  const loadAll = useCallback(async () => {
    if (!cpId) { setLoading(false); return }
    // В просмотре сначала учётка: её правило (с регистрации или обычная) применяется до чтения реестра.
    if (previewActive && previewAccount === undefined) return
    if (previewAccountError) { setLoading(false); return }
    setLoading(true)
    setLoadError('')
    try {
      const tenderList = await loadTenderList()
      setBidsEnabled(tenderList.bids)
      setAllTenders(tenderList.list)
      setListVersion((v) => v + 1)
    } catch (err) {
      console.error('Кабинет подрядчика:', err)
      setLoadError(err.message || 'Не удалось загрузить данные кабинета.')
    } finally {
      setLoading(false)
    }
  }, [cpId, loadTenderList, previewActive, previewAccount, previewAccountError])

  useEffect(() => { loadAll() }, [loadAll])
  // Код экрана тендера — вместе со списком, а не после него: иначе открытый тендер ждал бы ещё и загрузку кода. Сбой здесь молчит:
  // при открытии тендера код запрашивается снова (lazy выше).
  useEffect(() => { if (tab === 'tenders' && cpId) loadTenderScreen().catch(() => {}) }, [tab, cpId])

  const { open: openRows, done: doneRows, shown: shownTenders } = useMemo(
    () => splitCabinetTenders(allTenders, { selfRegistered: selfView }),
    [allTenders, selfView])
  // Поиск тендера — среди всего, что кабинет показывает: завершённый открывается и по прямой ссылке. Отказавшийся открытый, «Приостановка» и
  // «Подготовка ВОР» — нет.
  const activeTender = useMemo(
    () => shownTenders.find(t => t.id === activeTenderId) || null,
    [shownTenders, activeTenderId])

  // Тендер, из которого пришли: только из списка кабинета и со своим доступом — иначе ни ссылки возврата, ни анкеты тендера.
  const fromTender = useMemo(() => {
    const t = fromTenderId ? shownTenders.find((x) => x.id === fromTenderId) : null
    return t?.access
      ? { id: t.id, number: t.public_tender_number, objectName: t.objects?.name || '', canEdit: canEditOffer(t) }
      : null
  }, [shownTenders, fromTenderId])

  // ── Действия ──────────────────────────────────────────────────────────────
  // Что экран изменил (заявка подана, отказ) — в строку списка.
  const handleTenderChange = useCallback((patch) => {
    setAllTenders(prev => prev.map(t => (t.id === activeTenderId ? { ...t, ...patch } : t)))
  }, [activeTenderId])
  // Отказ от участия: тендера в «Открытых» больше нет — к реестру.
  const handleDeclined = useCallback(async () => {
    setSearchParams({}, { replace: true })
    await loadAll()
  }, [setSearchParams, loadAll])
  // Сводка расценки из рабочего места — в строку списка без перечитывания.
  const handleBidSummary = useCallback(({ priced, total }) => {
    setAllTenders(prev => prev.map(t => (t.id === activeTenderId && (t.pricedCount !== priced || t.pricedTotal !== total)
      ? { ...t, pricedCount: priced, pricedTotal: total } : t)))
  }, [activeTenderId])

  const tenderNumbers = useMemo(() => new Map(allTenders.map(t => [t.id, t.public_tender_number])), [allTenders])
  const contractor = useMemo(
    () => ({ id: cpId, name: contractorInfo?.name || '', selfRegistered: selfView }),
    [cpId, contractorInfo?.name, selfView])

  // ── Реестр: вкладка, поиск, «Участвую», сортировка ──
  // Вкладки — всем, кроме учётки с регистрации (ей завершённые не показываются). Вкладка — в адресе: «назад» из тендера возвращает на неё.
  const showTabs = !selfView
  const listTab = showTabs && searchParams.get('list') === 'done' ? 'done' : 'open'
  const isDone = listTab === 'done'
  const tabRows = isDone ? doneRows : openRows
  const selectListTab = (key) => setSearchParams(key === 'done' ? { list: 'done' } : {})

  const mineCount = useMemo(() => openRows.filter(t => t.access || t.participationStatus).length, [openRows])
  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase().replace(/ё/g, 'е')
    return tabRows.filter(t => (isDone || !onlyMine || t.access || t.participationStatus) && (!q || tenderSearchText(t).includes(q)))
  }, [tabRows, isDone, onlyMine, searchQuery])

  // Итоги — только видимым строкам вкладки «Завершённые» (после поиска) и только пока открыт реестр. В просмотре без выбранной учётки итог
  // не спрашивается (функция администратору без учётки отказывает, а чужую учётку подставлять нельзя) — строки пишут «Тендер завершён».
  // Прочитанные итоги помнятся для организации, учётки и версии списка: смена любой из них или перечитывание реестра начинает заново.
  const noResults = previewActive && !effectiveAccountId
  const results = useCabinetTenderResults(
    isDone && tab === 'tenders' && !activeTenderId && !loading && !noResults ? filteredRows.map(t => t.id) : [],
    { accountId: effectiveAccountId, scope: resultScope(cpId, effectiveAccountId, listVersion) })
  // Итог строки: undefined — читается, null — итога нет, иначе результат.
  const resultOf = useCallback((t) => (noResults ? null : results.get(t.id)), [noResults, results])

  const registryRows = useMemo(() => {
    const value = SORTERS[sort.key]
    const sign = sort.dir === 'asc' ? 1 : -1
    const ctx = { bidsEnabled, done: isDone, resultOf }
    // Пустое значение — в конце при любом направлении; равные — по номеру тендера, затем по id (порядок не зависит от загрузки).
    return [...filteredRows].sort((a, b) => {
      const av = value(a, ctx)
      const bv = value(b, ctx)
      const aEmpty = isEmptyValue(av)
      if (aEmpty !== isEmptyValue(bv)) return aEmpty ? 1 : -1
      const primary = aEmpty ? 0 : sign * compareValues(av, bv)
      return primary || (a.public_tender_number ?? 0) - (b.public_tender_number ?? 0) || String(a.id).localeCompare(String(b.id))
    })
  }, [filteredRows, sort, bidsEnabled, isDone, resultOf])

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

  return (
    <div className="cab-page">
      {/* Договоры — раньше списка тендеров: раздел его не ждёт и не падает вместе с ним. */}
      {tab === 'contracts' && !previewAccountError ? (
        previewAccount === undefined ? (
          <LoadingState label="Загружаем записи…" />
        ) : (
          <Suspense fallback={<div className="cab-state">Загрузка…</div>}>
            <ContractorContracts key={cpId} cpId={cpId} organization={contractorInfo?.name || ''} />
          </Suspense>
        )
      ) : loading ? (
        <LoadingState label="Загружаем записи…" />
      ) : previewAccountError ? (
        <div className="cab-state cab-state-error">{previewAccountError}</div>
      ) : loadError ? (
        <div className="cab-state cab-state-error">{loadError}</div>
      ) : tab === 'company' ? (
        <Suspense fallback={<div className="cab-state">Загрузка…</div>}>
          <ContractorCompanyTab card={orgCard} error={orgCardError} preview={previewActive}
            companyAnswers={companyAnswers} onCompanyAnswers={setCompanyAnswers}
            answersFailed={companyAnswersFailed} onRetry={retryCompany} retrying={companyRetrying}
            fromTender={fromTender} previewCounterpartyId={previewActive ? cpId : null} />
        </Suspense>
      ) : activeTenderId ? (
        !activeTender ? (
          <main className="cab-main cab-tender">
            <Link to="/contractor" className="cab-back">← Все тендеры</Link>
            <div className="cab-state">Этот тендер недоступен: у вашей организации нет к нему доступа или она отказалась от участия.</div>
          </main>
        ) : (
          <Suspense fallback={<div className="cab-state">Загрузка…</div>}>
            <ContractorTenderScreen
              tender={activeTender}
              contractor={contractor}
              previewCounterpartyId={previewActive ? cpId : null}
              previewAccountId={previewActive ? effectiveAccountId : null}
              tenderNumbers={tenderNumbers}
              companyCard={bidCard}
              companyAnswers={bidAnswers}
              onCompanyAnswers={setCompanyAnswers}
              backTo={activeTender.isOpen === false ? '/contractor?list=done' : '/contractor'}
              onTenderChange={handleTenderChange}
              onSummary={handleBidSummary}
              onDeclined={handleDeclined}
            />
          </Suspense>
        )
      ) : (
        <div className="tenders-page ui-work tp-dense cab-registry">
          <div className="page-header page-header-tenders hdr-tone--sky cab-head">
            <h2>
              <IconTile tone="sky" className="page-icon-tile"><IconHardHat size={17} /></IconTile>
              {isDone ? 'Завершённые тендеры' : 'Открытые тендеры'}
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
          {showTabs && (
            <div className="tender-tabs" role="tablist" aria-label="Тендеры">
              <button type="button" role="tab" className={`tender-tab${isDone ? '' : ' active'}`} aria-selected={!isDone} onClick={() => selectListTab('open')}>
                Открытые<span className="tender-tab-count">{openRows.length}</span>
              </button>
              <button type="button" role="tab" className={`tender-tab${isDone ? ' active' : ''}`} aria-selected={isDone} onClick={() => selectListTab('done')}>
                Завершённые<span className="tender-tab-count completed">{doneRows.length}</span>
              </button>
            </div>
          )}
          {tabRows.length === 0 ? (
            <div className="cab-state">
              {isDone
                ? 'Завершённых тендеров пока нет.'
                : bidsEnabled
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
                {!isDone && (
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
                )}
                <span className="cab-shown">Показано {registryRows.length} из {tabRows.length}</span>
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
                      {sortableTh('participation', 'Ваше участие', isDone ? 'Итог тендера' : 'Ваше участие')}
                      {sortableTh('tender_end_date', 'Приём КП', 'Приём предложений')}
                      {sortableTh('responsible_name', 'Ответственный инженер', 'Ответственный инженер по тендеру')}
                      <th><span className="ui-sr-only">Открыть</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {registryRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="no-data">
                          {searchQuery.trim() ? 'По запросу ничего не найдено.' : isDone ? 'Завершённых тендеров пока нет.' : 'Вы пока не участвуете в открытых тендерах.'}
                        </td>
                      </tr>
                    ) : registryRows.map(t => {
                      const left = isDone ? null : daysLeft(t.tender_end_date)
                      const chip = isDone ? null : participationChip(t, bidsEnabled)
                      const number = t.public_tender_number ?? '—'
                      return (
                        <tr key={t.id}>
                          <TenderNumCell number={t.public_tender_number} />
                          <TenderObjectCell name={t.objects?.name} address={t.objects?.address} />
                          <TenderDescCell text={t.work_description} textClassName="rg-desc" />
                          {isDone ? (
                            <ResultCell result={resultOf(t)} />
                          ) : (
                            <td data-label="Ваше участие">
                              {chip
                                ? <span className={`cab-chip ${chip.cls}`}>{chip.label}</span>
                                : <span className="cab-muted">Не участвуете</span>}
                              {t.pricedCount > 0 && <div className="cab-priced">расценено {t.pricedCount}</div>}
                            </td>
                          )}
                          <TenderDeadlineCell date={t.tender_end_date} remaining={left != null && left >= 0 && left <= 3 ? left : null} />
                          <ResponsibleCell name={t.responsible_name} phone={t.responsible_phone} />
                          <TenderOpenCell to={tenderHref(t.id)} ariaLabel={`Перейти к тендеру № ${number}`} />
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
    </div>
  )
}

export default ContractorCabinetPage
