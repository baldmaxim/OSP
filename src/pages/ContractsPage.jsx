import { Fragment, useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react'
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router-dom'
import { db, signal } from '../api'
import { useRole } from '../contexts/RoleContext'
import { CURRENCY_OPTIONS, formatMoney } from '../utils/estimateImport'
import FilterDropdown from '../components/FilterDropdown'
import SignalReviewDialog from '../components/SignalReviewDialog'
import CounterpartyInfoModal from '../components/counterparty/CounterpartyInfoModal'
import VorDivisionChip from '../components/VorDivisionChip'
import VorDivisionFilter from '../components/VorDivisionFilter'
import DocStorageStructureModal from '../components/DocStorageStructureModal'
import ContractDocsModal from '../components/ContractDocsModal'
import ContractNumberingModal from '../components/ContractNumberingModal'
import {
  CONTRACT_KINDS, DEFAULT_KIND, codeKey, fullNumberKey, isNumberLocked, isNumberRepeat, isSchemeNumberTaken, kindLabel, kindMark,
  manualNumberWarnings, nextContractNumber, parseSchemeNumber,
  numberKey, parseContractNumber,
} from '../utils/contractNumbering'
import { isMissingNumbering, loadContractNumberColumns, loadNumberCounters } from '../services/contractNumbering'
import DpRequestCreateButton from '../components/dpRequests/DpRequestCreateButton'
import { CONTRACTS_STRUCTURE } from '../utils/docStorageStructures'
import { IconDocsStack, IconSearch, IconObject, IconJoint, IconUser } from '../components/icons/ToolbarIcons'
import { IconContracts } from '../components/icons/NavIcons'
import IconTile from '../components/IconTile'
import useBodyClass from '../hooks/useBodyClass'
// Модалка импорта тянет тяжёлый xlsx-js-style — грузим лениво, только при открытии.
const ContractsImportModal = lazy(() => import('../components/ContractsImportModal'))
import { deleteDocument } from '../services/s3'
import { fetchAllRows } from '../utils/fetchAllRows'
import { registryCounts, registryRows } from '../utils/contractRegistryTabs'
import {
  DEFAULT_SORT, defaultRegistryView, pruneRegistryView, readRegistryView, registryViewKey, releaseRestoreDecision, removeLegacyRegistryView,
  shouldRestoreView, sortableKeys, writeRegistryView,
} from '../utils/contractRegistryView'
import { matchNotice, softWarningText } from '../utils/signalReview'
import { amendmentTargets, docIdLabel, docIdSearchText, docIdText, findAmendmentTargets, labelDocIds, resolveDocId } from '../utils/contractDocId'
import { contractParties, counterpartyFilterOptions, hasCounterparty, matchCounterpartyOption } from '../utils/contractCounterpartyFilter'
import { counterpartyLabeler } from '../utils/counterpartyIdentity'
import { counterpartyFits } from '../utils/counterpartyFormerNames'
import { useFormerNames } from '../hooks/useFormerNames'
import { docTender, tenderChoices, tenderOptionLabel, tenderTitle } from '../utils/contractTender'
import { VOR_DIVISIONS, VOR_DIVISION_LABEL, NO_VOR_DIVISION } from '../utils/vorDivisions'
import { contractDivisionEnabled, contractDivisionOf } from '../utils/contractDivision'
import { LAWYER_FIELD, contractLawyerName, contractLawyerSaveError, lawyerNameById, lawyerOptions, shownLawyerId } from '../utils/contractLawyer'
import { fetchOspLawyers, employeesById } from '../services/employees'
import { findPartyFollowers, followersCount, followersText, movePartyFollowers } from '../services/contractPartyFollow'
import { logContractEvent as writeContractEvent, saveContractField, saveContractStatus } from '../services/contractFields'
import { STATUS_LABEL, STATUS_OPTIONS, statusOption } from '../utils/contractStatus'
import { isContractOverdue, todayIso } from '../utils/contractOverdue'
import { formatPercent, gpMarkup } from '../utils/contractAmounts'
import { formatDateRu } from '../utils/contractDates'
import { formatPersonShortName } from '../utils/personName'
import InlineDateCell from '../components/contracts/InlineDateCell'
import {
  DOC_TYPE,
  DOC_TYPES,
  DOC_TYPE_LABEL,
  DOC_TYPE_SHORT,
  OVERRIDABLE_FIELDS,
  OVERRIDABLE_FIELD_LABEL,
  buildDocIndex,
  collectChangedFields,
  currentTerms,
  effectiveDocumentAmount,
  effectiveValues,
  flattenTree,
  hasAppliedPsdc,
  isAmendment,
  isCompleted,
  liveChildren,
  planAmendment,
  registryAmount,
} from '../utils/contractAmendments'
import {
  buildAppendixTree,
  reorderSiblings,
  nextSortOrder,
  indentUpdates,
  outdentUpdates,
} from '../utils/appendixTree'
import { useIsPhone, useElementNarrowerThan } from '../hooks/useMediaQuery'
import '../components/ContractRegistry.css'
// Оформление реестра — отдельным файлом и ПОСЛЕ базовых стилей: при равной
// специфичности перекрывает их (шапка, выравнивание, ширины колонок).
import '../components/ContractRegistryPolish.css'
// Раскрытый договор (список его ДС) и подразделение договора.
import '../components/ContractRegistryExpanded.css'
import '../components/MobileCards.css'
// Рабочий стиль разделов (шапка, вкладки, панель — как у «Тендеров» и «Заявки на ДС»):
// docs/UI_GUIDELINES.md. Импортируется после CSS страницы.
import '../styles/fonts.css'
import '../styles/workUi.css'
import { LoadingState } from '../shared/ui/loading-state'

// Ссылки реестра на карточку несут признак «пришли из реестра»: «←» карточки тогда возвращает на запись истории назад (navigate(-1)), а не
// открывает реестр заново; вид реестра в любом случае восстанавливается из sessionStorage (utils/contractRegistryView.js).
const FROM_REGISTRY = { fromRegistry: true }

// Реестр общий для двух отделов, поэтому у объекта показываем, к какому он относится:
// ОС — основное строительство, ГО — гарантийное обслуживание.
const isWarrantyObject = (status) => status === 'warranty_service'
const ObjectDeptBadge = ({ status }) => (
  <span
    className={`obj-dept-badge ${isWarrantyObject(status) ? 'is-go' : 'is-os'}`}
    title={isWarrantyObject(status) ? 'Гарантийное обслуживание' : 'Основное строительство'}
  >{isWarrantyObject(status) ? 'ГО' : 'ОС'}</span>
)

// Частые ставки НДС (задача 382): зависят от системы налогообложения контрагента.
const VAT_RATE_OPTIONS = ['', '0', '5', '7', '10', '20', '22']

// Тип документа: основной договор и два вида ДС. Подписи и правила — в
// utils/contractAmendments (одна реализация на форму, реестр и импорт).
const RECORD_TYPE_OPTIONS = DOC_TYPES.map(t => ({ value: t.value, label: t.label }))

// Отдел (03.11, решение пользователя): реестр делится на основное строительство и гарантийное обслуживание — по объекту
// документа. 11.11.2026 (реестр разгружен): «ОС и ГО» вместо «Все договоры». 24.11.2026 (решение пользователя): отдел — один
// выпадающий список в шапке, по умолчанию «ОС и ГО» при каждом открытии (выбор больше не запоминается); фильтров «Наши
// договоры», «Просрочено», «Не в Larix» нет. 18.12.2026 (решение владельца): фильтров «Тендер» и «Сверка Signal» тоже нет.
const DEPTS = [
  { key: 'all', label: 'ОС и ГО', hint: 'Основное строительство и гарантийное обслуживание' },
  { key: 'main_construction', label: 'ОС', hint: 'Основное строительство: договоры и ДС по объектам ОС' },
  { key: 'warranty_service', label: 'ГО', hint: 'Гарантийное обслуживание: договоры и ДС по объектам ГО' },
]
// Прежний ключ запомненного отдела: убираем, чтобы реестр не открывался выбранным когда-то отделом.
const DEPT_STORAGE_KEY = 'contracts-dept'

// Договоры и ДС лежат в одной таблице: строки — договоры, ДС раскрываются списком под своим договором (registryRows). Вкладок
// вида «Договоры и ДС / Договоры / ДС» нет с 18.12.2026 (решение владельца); числа на кнопках статуса — договоры и ДС вместе
// (registryCounts), над таблицей — «Показано … договоров · ДС к ним: M».
// Прежний ключ запомненного вида документа: убираем, чтобы старый выбор не остался в браузере мёртвым грузом.
const DOC_KIND_STORAGE_KEY = 'contracts-doc-kind'
// «Компактный вид» (18.12.2026): включён по умолчанию, убирает столбцы «Статус», «Юрист» и «Принят в работу». Выбор помнит
// браузер; прежний ключ кнопки «Скрыть столбцы» убирается.
const COMPACT_STORAGE_KEY = 'contracts-compact'
const OLD_COMPACT_STORAGE_KEY = 'contracts-hide-tail-columns'

// Сортировка по номеру: «2» раньше «10», документы без номера — в конце при
// любом направлении.
function compareDocNumbers(a, b, dir) {
  const na = (a.contract_number || '').trim()
  const nb = (b.contract_number || '').trim()
  if (!na || !nb) return na ? -1 : nb ? 1 : 0
  return na.localeCompare(nb, 'ru', { numeric: true, sensitivity: 'base' }) * dir
}

// Вкладки по статусу, правила — inTab (utils/contractRegistryTabs). «В работе» — вся незавершённая работа: новая заявка, в
// работе, ожидание подписания на бумаге; точный статус — в строке. 03.11: семь вкладок сведены к пяти — на сайте в «Заявках
// на заключение» было 0 документов, в «Ожидании подписания» 2. 11.11.2026: «Все» — не кнопка, а состояние «статус не
// выбран» (activeTab 'all'): статусы — переключатели, повторное нажатие на выбранный возвращает все статусы. Числа на кнопках —
// договоры и ДС вместе.
const TABS = [
  { key: 'all', label: 'Все', hint: 'Все статусы, кроме удалённых' },
  { key: 'in_work', label: 'В работе', hint: 'Новые заявки, в работе и ожидание подписания в бумажном виде' },
  { key: 'paused', label: 'Приостановка' },
  { key: 'completed', label: 'Завершено' },
  { key: 'deleted', label: 'Удаленные' },
]
const STATUS_CHIPS = TABS.filter(t => t.key !== 'all')

const EMPTY_FORM = {
  record_type: 'dp',
  contract_kind: DEFAULT_KIND,
  parent_contract_id: '',
  contract_number: '',
  contract_date: '',
  object_id: '',
  contract_amount: '',
  gp_amount: '',
  handled_by_us: false,
  currency: 'RUB',
  vat_rate: '',
  amount_includes_vat: true,
  warranty_retention_percent: '',
  warranty_retention_period: '',
  work_start_date: '',
  work_end_date: '',
  accepted_date: '',
  signed_date: '',
  warranty_period: '',
  status: 'new_request',
  tender_id: '',
  work_name: '',
  // Ответственный юрист — учётка юриста ОСП (contracts.responsible_user_id, 20270226); прежнее responsible_contact_id форма не пишет.
  responsible_user_id: '',
  notes: '',
  gen_director_name: '',
  phone: '',
  email: '',
  bsm: '',
  comments: '',
  // Подразделение договора (миграция 20261112): только у договора, ДС берут подразделение договора.
  division: '',
}

// Читаемое обозначение договора для сообщений и истории (номера может не быть).
function contractLabel(contractNumber) {
  return contractNumber ? `№ ${contractNumber}` : 'без номера'
}

// Склонение для счётчика пагинации: «договор / договора / договоров».
function pluralContracts(n) {
  const mod10 = n % 10
  const mod100 = n % 100
  const one = mod10 === 1 && mod100 !== 11
  const few = mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)
  return one ? 'договор' : few ? 'договора' : 'договоров'
}

// Нейтральные SVG-иконки действий (currentColor, единый размер 16×16).
const actionIconProps = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
  width: 16, height: 16, 'aria-hidden': true,
}
const EditIcon = () => (
  <svg {...actionIconProps}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
)
const TrashIcon = () => (
  <svg {...actionIconProps}>
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
  </svg>
)
const AddDocIcon = () => (
  <svg {...actionIconProps}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h6" />
    <path d="M14 2v6h6" />
    <path d="M18 14v6M15 17h6" />
  </svg>
)
const RestoreIcon = () => (
  <svg {...actionIconProps}>
    <path d="M3 7v6h6" />
    <path d="M3.51 13a9 9 0 1 0 2.13-9.36L3 7" />
  </svg>
)

function ContractRegistry() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const navigationType = useNavigationType()
  const { isAdmin, isSuperAdmin, userProfile, canEdit, scopedObjectIds, user, previewActive, previewRole, previewInfo } = useRole()
  // task 333: гейт add/edit/delete для раздела «contracts»
  const canEditContracts = canEdit('contracts')
  // Телефон: реестр рендерим карточками вместо широкой таблицы
  const isPhone = useIsPhone()
  // Всплывающие списки (фильтры, статус) рисуются порталом в <body> — им рабочий стиль через body-класс.
  useBodyClass('ui-work-portal')
  // Сотрудник объекта — руководитель строительства или экономист объекта, привязанный к объектам в «Ролях» (10.11.2026, решение
  // пользователя): видит только договоры своих объектов (fetchContracts), в фильтре — только свои объекты; общая папка
  // раздела, «Структура хранения» и «Стандартные приложения» (они для заведения договоров) ему не нужны. Договоры он не
  // заводит — это право правки раздела, его у этих ролей нет; заявку на заключение ДП подаёт плюсиком у вкладки «Все».
  const siteStaff = scopedObjectIds.length > 0

  // Вид реестра на время вкладки браузера (решение владельца 21.12.2026): поиск, фильтры, статус, отдел, страница, сортировка, раскрытые
  // договоры и отбор одного документа лежат в sessionStorage (utils/contractRegistryView.js), по записи истории: восстанавливаются при
  // возврате («←» карточки через navigate(-1), «Назад» браузера) и при обновлении страницы (F5). Вход из меню, хаба и ссылок, новая
  // вкладка и «Открыть в реестре» (?id=) — чистый реестр, как до этого решения. Ключ хранилища — с пользователем и режимом «как роль».
  // Читается один раз, при первой отрисовке.
  const viewKey = registryViewKey({ userId: user?.id, previewRole: previewActive ? (previewRole || previewInfo?.role || 'preview') : null })
  const entryKey = location.key
  const [initialView] = useState(() => {
    const restore = shouldRestoreView({ hasId: !!searchParams.get('id'), navigationType, entryKey })
    return (restore && readRegistryView(viewKey, entryKey)) || defaultRegistryView()
  })
  useEffect(() => {
    releaseRestoreDecision()
    removeLegacyRegistryView()
  }, [])
  // Раздел — единый реестр без выбора отдела: договоры ведутся и по объектам
  // основного строительства, и по объектам гарантийного обслуживания.
  const [activeTab, setActiveTab] = useState(initialView.activeTab)
  // Отдел: основное строительство, гарантийное обслуживание или оба; в новой вкладке — «ОС и ГО».
  const [dept, setDept] = useState(initialView.dept)
  useEffect(() => {
    try { localStorage.removeItem(DEPT_STORAGE_KEY) } catch { /* noop */ }
  }, [])
  // Охват «Наши договоры» снят из реестра (24.11.2026): счётчики и строки — по всему реестру.
  const scope = 'all'
  // Вкладок вида документа нет: ключ прежней памяти убираем (как ключ отдела).
  useEffect(() => {
    try { localStorage.removeItem(DOC_KIND_STORAGE_KEY) } catch { /* noop */ }
  }, [])

  const [contracts, setContracts] = useState([])
  const [objects, setObjects] = useState([])
  const [counterparties, setCounterparties] = useState([])
  // Действующие юристы ОСП (list_osp_lawyers, 20270226): «Ответственный юрист» — только они (utils/contractLawyer.js).
  const [employees, setEmployees] = useState(() => new Map())
  const [tenders, setTenders] = useState([])
  const [loading, setLoading] = useState(false)
  // Реестр прочитан хотя бы раз — до этого переход «Открыть в реестре» (?id=) ждёт, а не говорит «не найден».
  const [contractsLoaded, setContractsLoaded] = useState(false)
  const [showModal, setShowModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [editingContract, setEditingContract] = useState(null)

  // Task 168: поиск контрагента. Договор может быть многосторонним (трёхсторонний):
  // formCounterpartyIds — упорядоченный список сторон, первый = основной (contracts.counterparty_id).
  const [counterpartySearch, setCounterpartySearch] = useState('')
  const [counterpartyDropdownOpen, setCounterpartyDropdownOpen] = useState(false)
  const [formCounterpartyIds, setFormCounterpartyIds] = useState([])

  // Приложения объектов
  const [showAttachmentsModal, setShowAttachmentsModal] = useState(false)
  // Справочник «Структура хранения документов» + корень хранилища, который в
  // нём показывается (значение поднимается из карточки пути в окне «Документы»).
  const [showStorageStructure, setShowStorageStructure] = useState(false)
  // «Документы раздела»: шаблоны, структура хранения, приложения, импорт Excel и загрузка ПСДЦ — одним окном.
  const [showDocsMenu, setShowDocsMenu] = useState(false)
  // Нумерация договоров по объектам (миграция 20270110, utils/contractNumbering.js): коды объектов — objects.contract_code,
  // счётчики — contract_number_counters. supported: false — нумерации нет (missing: миграции нет — форма как раньше).
  // С миграции 20270431 номер присваивает база при сохранении (numberAuto), форма показывает предварительный.
  // numberManual — номер в форме набрал человек (в том числе стёр): пока не набрал, форма нового договора сама ставит
  // следующий номер выбранного объекта и меняет его при смене объекта; «Подставить» возвращает подстановку.
  const [numbering, setNumbering] = useState({ supported: null, counters: [], missing: false })
  // Есть ли колонки номера и вида (loadContractNumberColumns): null — ответа ещё нет, failed — проверить не удалось. Пока ответа
  // нет, договор не сохраняют и из Excel не загружают: иначе новая страница повела бы себя как прежняя.
  const [numberColumns, setNumberColumns] = useState(null)
  const [showNumbering, setShowNumbering] = useState(false)
  const [numberManual, setNumberManual] = useState(false)
  // «Присвоить» в форме уже внесённого договора: номер выдаст база при сохранении (миграция 20270431).
  const [numberAssign, setNumberAssign] = useState(false)
  // «Присвоить» у договора без вида: сначала выбрать вид (миграция 20270431) — подпись под номером и фокус на списке.
  const [kindAsked, setKindAsked] = useState(false)
  const kindSelectRef = useRef(null)
  const [rootFolderPath, setRootFolderPath] = useState('')
  const [attachmentsObjectId, setAttachmentsObjectId] = useState('')
  const [objectAttachments, setObjectAttachments] = useState([])
  const [newAttachmentName, setNewAttachmentName] = useState('')
  const [newAttachmentDescription, setNewAttachmentDescription] = useState('')
  const [newAttachmentLink, setNewAttachmentLink] = useState('')
  // DnD-переупорядочивание приложений объекта (внутри одного уровня)
  const [draggedObjAtt, setDraggedObjAtt] = useState(null)     // id
  const [objAttDragOver, setObjAttDragOver] = useState(null)   // { id, position }
  const [formAttachments, setFormAttachments] = useState(new Set())
  const [availableAttachments, setAvailableAttachments] = useState([])
  // Task 188: dropdown состояние для приложений в форме
  const [attachmentsDropdownOpenForm, setAttachmentsDropdownOpenForm] = useState(false)
  // Раскрытый договор (18.12.2026, владелец): под строкой — только список его ДС (область ce2-area-ds); работа юриста, приложения,
  // пути и сведения — в карточке договора. Раскрывает щелчок по строке или по «ДС: N»; раскрытых может быть несколько, у договора без
  // ДС раскрывать нечего. Какие раскрыты — ниже (isRowOpen): здесь только переключённые человеком.
  const [rowToggled, setRowToggled] = useState(() => new Set(initialView.rowToggled))

  const [formData, setFormData] = useState(EMPTY_FORM)
  // Форма ДС: документ, к которому его создают, и унаследованный снимок условий.
  // Снимок нужен, чтобы понять, ЧТО соглашение реально меняет (changed_fields):
  // пустое поле — это не изменение, иначе ДС молча вернул бы прежние условия.
  const [amendmentTarget, setAmendmentTarget] = useState(null)
  const [amendmentInherited, setAmendmentInherited] = useState(null)

  // Панель фильтров реестра (over-table, in-memory)
  // Множественный выбор: договоры часто смотрят сразу по нескольким объектам
  // одного комплекса. Пустой массив = фильтр не применён.
  const [filterObjectIds, setFilterObjectIds] = useState(initialView.filterObjectIds)
  const [filterCounterpartyIds, setFilterCounterpartyIds] = useState(initialView.filterCounterpartyIds)
  const [filterLawyerId, setFilterLawyerId] = useState(initialView.filterLawyerId)
  const [searchText, setSearchText] = useState(initialView.searchText)
  // Сверка с Signal (23.11.2026): сервер сверки может быть выключен или не настроен — тогда сообщения после сохранения и
  // окна нет и реестр работает как раньше. signalStatus — ответ /api/signal/status. С 18.12.2026 в реестре нет ни значков
  // путей, ни фильтра «Сверка Signal», ни полосы «данные устарели», ни загрузки меток (signal.allMarks): остаётся сообщение
  // после сохранения формы («Сверить» / «Позже») и окно сверки по id; сверка по документу — в карточке договора.
  const [signalStatus, setSignalStatus] = useState(null)
  const [signalDialog, setSignalDialog] = useState(null) // { contractId } — окно сверки по id, без строки в таблице
  const [signalNotice, setSignalNotice] = useState(null) // сообщение после сохранения (Р8)
  const signalNoticeRef = useRef(null)
  const signalSeq = useRef(0)
  // Окно контрагента (18.12.2026, этап Р-в): открывает имя контрагента в строке таблицы. { party — запись стороны, rowId — строка, из
  // которой открыли }: по ним окно возвращает фокус на кнопку имени, даже если таблица перерисовала её. На телефоне имя — текст.
  const [cpWindow, setCpWindow] = useState(null)
  // Один документ — переход «Открыть в реестре» (?id=): { id — строка реестра (у ДС — его договор, у ДС без договора — само
  // ДС), label — «договор ID N» / «ДС ID N» }. Отбор по самой строке, а не по тексту ID: «42» нашёл бы десятки документов.
  const [focusDoc, setFocusDoc] = useState(initialView.focusDoc)
  // Подразделение договора (коды подразделений ВОР, NO_VOR_DIVISION — «Не указано»); пусто — все.
  const [filterDivisions, setFilterDivisions] = useState(initialView.filterDivisions)

  // Сортировка по клику на заголовок (default — по имени объекта, как раньше)
  const [sortKey, setSortKey] = useState(initialView.sortKey)
  const [sortDir, setSortDir] = useState(initialView.sortDir)

  // Пагинация реестра
  const [page, setPage] = useState(initialView.page)
  const [pageSize, setPageSize] = useState(initialView.pageSize)

  // Реестр договоров — общий для обоих отделов: и основное строительство (ОС),
  // и гарантийное обслуживание (ГО). Фильтра по статусу объекта здесь нет намеренно —
  // иначе договор, заведённый на объект ГО, пропадал бы из реестра сразу после сохранения.
  // Разделение по отделам, если понадобится, делается фильтром «Объект».

  // Универсальная запись в аудит-лог (task 187): строка — services/contractFields (та же, что пишет карточка договора).
  const logContractEvent = (contractId, eventType, payload = {}) =>
    writeContractEvent(contractId, eventType, payload, userProfile?.full_name)

  useEffect(() => {
    // Сразу — только то, без чего не нарисовать сам реестр: договоры, объекты
    // (фильтр) и юристы ОСП (юрист в строке).
    fetchContracts()
    fetchObjects()
    checkNumberColumns()
    fetchOspLawyers()
      .then(list => setEmployees(employeesById(list)))
      .catch(err => console.error('Ошибка загрузки юристов ОСП:', err.message))
    // Контрагенты и тендеры нужны ТОЛЬКО в форме договора и в импорте, но
    // грузились вместе с реестром и конкурировали с ним за соединения:
    // контрагентов больше тысячи, то есть это несколько последовательных
    // запросов. Откладываем их на простой браузера — к моменту, когда кто-то
    // откроет форму, они обычно уже здесь, а открытие страницы их не ждёт.
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 800))
    const cancelIdle = window.cancelIdleCallback || clearTimeout
    const handle = idle(() => { ensureFormRefs() })
    return () => cancelIdle(handle)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fetchContracts = async () => {
    try {
      setLoading(true)
      // Грузим ВЕСЬ реестр один раз (все статусы + удалённые), а по вкладкам фильтруем
      // в памяти — переключение вкладок мгновенное, без повторных запросов. Постранично
      // (fetchAllRows) — иначе потолок PostgREST в 1000 строк молча резал бы реестр.
      // Сотрудник, привязанный к объектам, получает договоры только своих объектов уже в ответе сервера (отбор в запросе;
      // в базе тот же отбор держит правило по строкам — охват по объектам). Отбор ниже в браузере остаётся запасным.
      const data = await fetchAllRows((from, to) => {
        let q = db
          .from('contracts')
          .select('*, objects(name, status), counterparties(id, name, inn, status), contract_counterparties(counterparty_id, sort_order, counterparties(id, name, inn, status)), tenders(work_description, public_tender_number)')
        if (scopedObjectIds.length > 0) q = q.in('object_id', scopedObjectIds)
        return q
          .order('contract_date', { ascending: true, nullsFirst: false })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      })

      // Задача 391: сортировка по объекту (затем по дате договора). Сортируем в JS,
      // т.к. серверный .order() по join-колонке objects.name недоступен.
      const filtered = (data || [])
        // Скоуп по объекту: руководитель, привязанный к объекту, видит только его договоры.
        .filter(c => scopedObjectIds.length === 0 || scopedObjectIds.includes(c.object_id))
        .sort((a, b) => {
          const cmp = (a.objects?.name || '').localeCompare(b.objects?.name || '', 'ru')
          if (cmp !== 0) return cmp
          return (a.contract_date || '').localeCompare(b.contract_date || '')
        })
      setContracts(filtered)
      setContractsLoaded(true)
      // Приложения к договору и понятийные соглашения реестр не грузит (18.12.2026): они — в карточке договора.
      setLoading(false)
    } catch (error) {
      console.error('Ошибка загрузки договоров:', error.message)
      setLoading(false)
    }
  }

  const fetchObjects = async () => {
    try {
      // Оба отдела: основное строительство И гарантийное обслуживание — договор
      // можно завести на любой объект. Сортировка по статусу ('main_construction'
      // < 'warranty_service') ставит ОС первыми, затем по имени.
      // contract_code — код объекта в номере договора (миграция 20270110); колонки нет — прежняя выборка, нумерации нет.
      const query = (cols) => db
        .from('objects')
        .select(cols)
        .order('status', { ascending: true })
        .order('name', { ascending: true })
      let { data, error } = await query('id, name, status, contract_code')
      if (error && isMissingNumbering(error)) {
        setNumbering({ supported: false, counters: [], missing: true });
        ({ data, error } = await query('id, name, status'))
      }
      if (error) throw error
      setObjects(data || [])
    } catch (error) {
      console.error('Ошибка загрузки объектов:', error.message)
    }
  }

  // Счётчики номеров по схеме — перед каждой новой формой: номер мог только что взять коллега.
  const refreshNumbering = async () => {
    try {
      const loaded = await loadNumberCounters()
      // Таблицы нет — миграции нет: больше не спрашиваем.
      const next = { ...loaded, missing: !loaded.supported }
      setNumbering(next)
      return next
    } catch (err) {
      // Не прочитались (сеть) — номер не подставляем, форма работает: номер вводится вручную; следующая форма спросит снова.
      console.error('Не удалось загрузить счётчики номеров договоров:', err.message)
      const failed = { supported: false, counters: [], missing: false }
      setNumbering(failed)
      return failed
    }
  }

  const checkNumberColumns = async () => {
    setNumberColumns(null)
    setNumberColumns(await loadContractNumberColumns())
  }

  const fetchCounterparties = async () => {
    try {
      // Постранично: контрагентов >1000, иначе потолок PostgREST молча режет список
      // и часть (например, по алфавиту после ~«Т») не появляется в форме договора.
      // Колонки перечислены явно: в форме нужны только название и ИНН (поиск идёт
      // по ним же), а select('*') тянул ещё адреса, примечания и виды работ —
      // на нескольких тысячах строк это заметный лишний объём.
      const data = await fetchAllRows((from, to) => db
        .from('counterparties')
        .select('id, name, inn, deleted_at')
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to))
      setCounterparties(data)
    } catch (error) {
      console.error('Ошибка загрузки контрагентов:', error.message)
    }
  }

  // Справочники, нужные только формам (контрагенты, тендеры). Грузим один раз:
  // при простое после отрисовки реестра либо при открытии формы — что раньше.
  const formRefsRef = useRef({ started: false })
  const [formRefsReady, setFormRefsReady] = useState(false)
  const ensureFormRefs = useCallback(async () => {
    if (formRefsRef.current.started) return formRefsRef.current.promise
    formRefsRef.current.started = true
    formRefsRef.current.promise = Promise.all([fetchCounterparties(), fetchTenders()])
      .then(() => setFormRefsReady(true))
      .catch(err => {
        // Дать повторить попытку: иначе одна сетевая ошибка навсегда оставила бы
        // форму без списков.
        formRefsRef.current.started = false
        console.error('Не удалось загрузить справочники формы договора:', err?.message || err)
      })
    return formRefsRef.current.promise
  }, [])

  const fetchTenders = async () => {
    try {
      // Постранично: шлюз отдаёт не больше 1000 строк, а тендеров уже под тысячу — старые выпали бы из выбора
      // тендера в форме договора и из подстановки работ, объекта и победителя.
      const data = await fetchAllRows((from, to) => db
        .from('tenders')
        .select('id, object_id, work_description, winner_counterparty_id, status, public_tender_number, parent_tender_id, deleted_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to))
      setTenders(data)
    } catch (error) {
      console.error('Ошибка загрузки тендеров:', error.message)
    }
  }

  // Управление приложениями объектов
  const fetchObjectAttachments = async (objectId) => {
    if (!objectId) { setObjectAttachments([]); return }
    try {
      const { data, error } = await db
        .from('object_contract_attachments')
        .select('*')
        .eq('object_id', objectId)
        .order('sort_order', { ascending: true })
      if (error) throw error
      setObjectAttachments(data || [])
    } catch (err) {
      console.error('Ошибка загрузки приложений:', err.message)
    }
  }

  const handleAddAttachment = async () => {
    if (!attachmentsObjectId || !newAttachmentName.trim()) return
    try {
      const { error } = await db
        .from('object_contract_attachments')
        .insert([{
          object_id: attachmentsObjectId,
          parent_id: null,
          number_label: null,       // авто-нумерация
          number_manual: false,
          name: newAttachmentName.trim(),
          description: newAttachmentDescription.trim() || null,
          link: newAttachmentLink.trim() || null,
          sort_order: nextSortOrder(objectAttachments, null),
        }])
      if (error) throw error
      setNewAttachmentName('')
      setNewAttachmentDescription('')
      setNewAttachmentLink('')
      fetchObjectAttachments(attachmentsObjectId)
    } catch (err) {
      console.error('Ошибка добавления приложения:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  const handleAddChildAttachment = async (parentId) => {
    if (!attachmentsObjectId) return
    try {
      const { error } = await db
        .from('object_contract_attachments')
        .insert([{
          object_id: attachmentsObjectId,
          parent_id: parentId,
          number_label: null,
          number_manual: false,
          name: '',
          sort_order: nextSortOrder(objectAttachments, parentId),
        }])
      if (error) throw error
      fetchObjectAttachments(attachmentsObjectId)
    } catch (err) {
      console.error('Ошибка добавления подпункта:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // Инлайн-правка поля приложения объекта (оптимистично + запись).
  const patchObjectAttachment = async (id, patch) => {
    setObjectAttachments(prev => prev.map(a => a.id === id ? { ...a, ...patch } : a))
    try {
      const { error } = await db.from('object_contract_attachments').update(patch).eq('id', id)
      if (error) throw error
    } catch (err) {
      console.error('Ошибка сохранения приложения:', err.message)
      alert('Ошибка: ' + err.message)
      fetchObjectAttachments(attachmentsObjectId)
    }
  }
  const handleUpdateObjectAttachment = (id, field, rawValue) => {
    const value = (rawValue ?? '').toString()
    const a = objectAttachments.find(x => x.id === id)
    if (!a) return
    if (field === 'number_label') {
      const trimmed = value.trim()
      if ((a.number_label || '') === trimmed && !!a.number_manual === !!trimmed) return
      patchObjectAttachment(id, { number_label: trimmed || null, number_manual: !!trimmed })
      return
    }
    // Пустые description/link храним как NULL.
    const norm = (field === 'description' || field === 'link') ? (value.trim() || null) : value
    if ((a[field] || '') === (norm || '')) return
    patchObjectAttachment(id, { [field]: norm })
  }

  // Иерархия / порядок приложений объекта.
  const persistObjAttUpdates = async (updates) => {
    if (!updates || updates.length === 0) return
    setObjectAttachments(prev => prev.map(a => {
      const u = updates.find(x => x.id === a.id)
      return u ? { ...a, ...u } : a
    }))
    try {
      await Promise.all(updates.map(u => {
        const { id, ...fields } = u
        return db.from('object_contract_attachments').update(fields).eq('id', id)
      }))
    } catch (err) {
      alert('Не удалось изменить структуру приложений: ' + (err.message || err))
      fetchObjectAttachments(attachmentsObjectId)
    }
  }
  const handleIndentObjAtt = (id) => {
    const upd = indentUpdates(objectAttachments, id)
    if (upd) persistObjAttUpdates(upd)
  }
  const handleOutdentObjAtt = (id) => {
    const upd = outdentUpdates(objectAttachments, id)
    if (upd) persistObjAttUpdates(upd)
  }
  const handleObjAttDrop = async (draggedId, targetId) => {
    const position = objAttDragOver?.position || 'before'
    setDraggedObjAtt(null)
    setObjAttDragOver(null)
    const pairs = reorderSiblings(objectAttachments, draggedId, targetId, position)
    if (!pairs) return
    setObjectAttachments(prev => prev.map(a => {
      const p = pairs.find(x => x.id === a.id)
      return p ? { ...a, sort_order: p.sort_order } : a
    }))
    try {
      await Promise.all(pairs.map(p =>
        db.from('object_contract_attachments').update({ sort_order: p.sort_order }).eq('id', p.id)
      ))
    } catch (err) {
      alert('Не удалось сохранить порядок: ' + (err.message || err))
      fetchObjectAttachments(attachmentsObjectId)
    }
  }


  const handleDeleteAttachment = async (id) => {
    if (!window.confirm('Удалить приложение из списка объекта?')) return
    try {
      const { error } = await db.from('object_contract_attachments').delete().eq('id', id)
      if (error) throw error
      fetchObjectAttachments(attachmentsObjectId)
    } catch (err) {
      console.error('Ошибка удаления приложения:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // При смене object_id в форме — подгружаем приложения объекта
  useEffect(() => {
    const loadFormAttachments = async () => {
      if (!formData.object_id) {
        setAvailableAttachments([])
        setFormAttachments(new Set())
        return
      }
      try {
        const { data, error } = await db
          .from('object_contract_attachments')
          .select('*')
          .eq('object_id', formData.object_id)
          .order('sort_order', { ascending: true })
        if (error) throw error
        const list = data || []
        setAvailableAttachments(list)
        // Чек-лист имеет смысл только при создании: отмеченные приложения станут
        // строками «Приложений к Договору». По умолчанию отмечены все.
        setFormAttachments(editingContract ? new Set() : new Set(list.map(a => a.id)))
      } catch (err) {
        console.error('Ошибка загрузки приложений объекта:', err.message)
      }
    }
    loadFormAttachments()
  }, [formData.object_id, editingContract])

  // Автоподтягивание данных из тендера
  const handleTenderChange = (tenderId) => {
    const t = tenderId ? tenders.find(x => x.id === tenderId) : null
    setFormData(prev => {
      const next = { ...prev, tender_id: tenderId || '' }
      if (t) {
        if (t.work_description && !prev.work_name) next.work_name = t.work_description
        if (t.object_id && !prev.object_id) next.object_id = t.object_id
      }
      return next
    })
    // Победитель тендера подставляется основной стороной — только если стороны ещё не выбраны.
    if (t?.winner_counterparty_id) {
      setFormCounterpartyIds(prev => prev.length === 0 ? [t.winner_counterparty_id] : prev)
    }
  }

  const availableTenders = useMemo(
    () => tenderChoices(tenders, { objectId: formData.object_id, selectedId: formData.tender_id }),
    [tenders, formData.object_id, formData.tender_id])
  const tenderOptions = useMemo(() => [
    ...(formData.tender_id ? [{ value: '', label: '— Без привязки —' }] : []),
    ...availableTenders.map(t => ({ value: t.id, label: tenderOptionLabel(t) })),
  ], [availableTenders, formData.tender_id])

  const formerNames = useFormerNames(counterparties.length > 0)
  const filteredCounterparties = useMemo(() => {
    // Контрагентов из «Удалённых» к договору не привязываем.
    const live = counterparties.filter(cp => !cp.deleted_at)
    if (!counterpartySearch.trim()) return live
    return live.filter(cp => counterpartyFits(cp, counterpartySearch, formerNames))
  }, [counterparties, counterpartySearch, formerNames])

  // Одноимённые компании в форме и сообщениях — с ИНН.
  const cpLabel = useMemo(() => counterpartyLabeler(counterparties), [counterparties])
  const partyLabel = (cp) => (cp ? cpLabel(cp) : '—')
  const partyLabelById = (id) => partyLabel(counterparties.find(cp => cp.id === id))

  // Выбранные стороны договора в порядке добавления (первая — основная).
  const selectedParties = useMemo(() => {
    return formCounterpartyIds
      .map(id => counterparties.find(cp => cp.id === id))
      .filter(Boolean)
  }, [counterparties, formCounterpartyIds])

  // ── Реестр: фильтры, сортировка, просрочка ─────────────────────────────
  // «Просрочено» — общее правило реестра и карточки договора (utils/contractOverdue.js): плановая дата подписания в прошлом, документ
  // не «Завершено». Сегодняшняя дата считается один раз, а не на каждую строку.
  const todayStr = useMemo(() => todayIso(), [])

  // Опции фильтра «Объект» — объекты выбранного отдела, по алфавиту; при «Все договоры» отдел виден по бейджу в списке.
  // Сотруднику объекта — только его объекты (чужие дали бы пустой реестр и показали бы, какие ещё объекты есть).
  const objectFilterOptions = useMemo(() =>
    objects.filter(o => (dept === 'all' || o.status === dept) && (!siteStaff || scopedObjectIds.includes(o.id)))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ru')),
  [objects, dept, siteStaff, scopedObjectIds])
  // Другой отдел: выбранные объекты чужого отдела дали бы пустой реестр без видимой причины.
  const changeDept = (next) => {
    setDept(next)
    if (next !== 'all') {
      const own = new Set(objects.filter(o => o.status === next).map(o => o.id))
      setFilterObjectIds(ids => ids.filter(id => own.has(id)))
    }
  }

  // Опции фильтра «Ответственный юрист» — действующие юристы ОСП, реально назначенные в договорах.
  const lawyerFilterOptions = useMemo(() => {
    const seen = new Map()
    contracts.forEach(c => {
      const id = shownLawyerId(c, employees)
      if (id && !seen.has(id)) seen.set(id, { id, name: lawyerNameById(employees, id) })
    })
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  }, [contracts, employees])

  // Опции для кастомных FilterDropdown (первая — «Все …»).
  const lawyerDropdownOptions = useMemo(
    () => [{ value: '', label: 'Все юристы' }, ...lawyerFilterOptions.map(l => ({ value: l.id, label: l.name }))],
    [lawyerFilterOptions])

  // Выбор юриста (строка, форма): только действующие юристы ОСП (решение пользователя 23.11.2026).
  const lawyerChoices = useMemo(() => lawyerOptions(employees), [employees])
  const lawyerDropdownChoices = useMemo(() => [{ value: '', label: '—' }, ...lawyerChoices], [lawyerChoices])

  // Дерево документов строим один раз из уже загруженного реестра: связи нужны и
  // реестру (актуальная сумма, счётчик ДС), и форме (наследование условий).
  // Считаем по ЖИВЫМ документам — удалённый ДС на условия не влияет.
  const docIndex = useMemo(() => buildDocIndex(contracts.filter(c => !c.deleted_at)), [contracts])
  // ID для показа (131, у ДС — 131.1) — по всему реестру вместе с «Удалёнными»: у удалённого ДС он такого же вида.
  const idIndex = useMemo(() => buildDocIndex(contracts), [contracts])
  // Одно число «Сумма» строк верхнего уровня (договор; ДС без договора своей строкой) — действующая сумма ДП: id → сумма. Один
  // расчёт на строку, карточку телефона и сортировку по столбцу (в компараторе не пересчитывается). Строка ДС в раскрытом списке под
  // договором показывает собственную сумму документа (effectiveDocumentAmount).
  const amountById = useMemo(() => new Map(contracts.map(c => [c.id, registryAmount(c, docIndex)])), [contracts, docIndex])

  // Числа на кнопках статуса — договоры и ДС вместе (вид 'all'), с учётом отдела.
  const { tabs: tabCounts } = useMemo(
    () => registryCounts(contracts, { scope, dept }),
    [contracts, scope, dept])

  // Сверка с Signal: сервер выключен, не настроен или недоступен — { enabled: false }, остальное остаётся прежним. Право вести
  // сверку (signalCanEdit) нужно сообщению после сохранения и окну сверки; меток по документам реестр не загружает.
  const signalOn = !!signalStatus?.enabled
  const signalCanEdit = signalOn && !!signalStatus.canEdit && canEditContracts
  useEffect(() => {
    let off = false
    signal.status().then((st) => {
      if (!off) setSignalStatus(st)
    })
    return () => { off = true }
  }, [])
  // Решение человека в окне сверки сохранено сервером: ссылка договора на Signal (если сменилась) обновляется сразу.
  const handleSignalChanged = useCallback((r) => {
    if (!r?.contractId) return
    if ('signalLink' in r) setContracts(prev => prev.map(c => (c.id === r.contractId ? { ...c, signal_link: r.signalLink || null } : c)))
    // Папка подтверждена, но корпус, очередь или секция не совпали / это папка допсоглашения (В-11, С-41) — человек должен это
    // увидеть.
    const warned = softWarningText(r.warning)
    setSignalNotice((n) => (warned
      ? { contractId: r.contractId, kind: 'warn', info: true, headline: 'Папка в Signal подтверждена', text: warned }
      : (n && n.contractId === r.contractId ? null : n)))
  }, [])
  // Куда вернуть фокус, когда окно сверки закрыто, а открывшая его кнопка исчезла (сообщение убрали): панель фильтров.
  const focusRegistryToolbar = useCallback(() => document.querySelector('.cr-toolbar input, .cr-toolbar button'), [])
  // Сверка после сохранения (Р8): по снимку, без SIGNAL; ждём не дольше 3 с и сохранение не задерживаем (вызов не ждут).
  // Нашлась папка или противоречие — сообщение с «Сверить» / «Позже»; ничего — без сообщения.
  const checkSignalAfterSave = useCallback(async (contractId, headline) => {
    if (!signalCanEdit || !contractId) return
    const mine = ++signalSeq.current
    const res = await signal.match([contractId], { timeoutMs: 3000 })
    if (mine !== signalSeq.current) return
    const item = res.items.find((i) => i.id === contractId)
    if (!item) return
    const notice = matchNotice(item)
    setSignalNotice((n) => (notice ? { contractId, headline, ...notice } : (n && n.contractId === contractId ? null : n)))
  }, [signalCanEdit])

  // Сообщение появилось под панелью фильтров, а человек мог сохранить форму на 80-й строке: страница прокручивается к нему
  // (С-13). Фокус не забираем — он остаётся там, где его оставило закрытие формы.
  useEffect(() => {
    if (signalNotice) signalNoticeRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [signalNotice])

  // Реестр загружается целиком; по вкладкам фильтруем в памяти (мгновенно). Под договором — его ДС этой вкладки (nested);
  // договор в другом статусе, у которого есть ДС на вкладке, — строкой ради них (context).
  const tabView = useMemo(
    () => registryRows(contracts, { scope, tab: activeTab, dept }),
    [contracts, scope, activeTab, dept])
  const tabContracts = tabView.rows
  const nestedDsOf = (contractId) => tabView.nested.get(contractId) || []

  // Поиск находит договор и по номеру, ID или предмету его ДС — у таких договоров ДС раскрыты сразу.
  const searchHitsOf = useCallback((view) => {
    const q = searchText.trim().toLowerCase()
    const hits = new Set()
    if (!q) return hits
    for (const [rootId, list] of view.nested) {
      const found = list.some(ds => [
        ds.contract_number,
        ds.display_id != null ? String(ds.display_id) : '',
        docIdSearchText(ds, idIndex, q),
        ds.work_name,
      ].filter(Boolean).join(' ').toLowerCase().includes(q))
      if (found) hits.add(rootId)
    }
    return hits
  }, [searchText, idIndex])
  const dsSearchHits = useMemo(() => searchHitsOf(tabView), [searchHitsOf, tabView])

  // Раскрытые договоры: найденные поиском по их ДС и договоры, показанные ради своих ДС, раскрыты сразу, щелчок по строке или «ДС: N»
  // переключает от этого состояния. Раскрывается только договор с ДС этого статуса (hasDs): у остальных раскрывать нечего — ни стрелки,
  // ни щелчка. Новый поиск, вкладка, фильтр или страница — заново (сброс rowToggled ниже, у пагинации).
  const hasDs = (docId) => nestedDsOf(docId).length > 0
  const isRowOpen = (docId) =>
    hasDs(docId) && ((dsSearchHits.has(docId) || tabView.context.has(docId)) !== rowToggled.has(docId))
  const toggleRow = (docId) => {
    if (!hasDs(docId)) return
    setRowToggled(prev => {
      const next = new Set(prev)
      if (next.has(docId)) next.delete(docId)
      else next.add(docId)
      return next
    })
  }

  // Подразделение договора (миграция 20261112): колонки ещё нет — ни плашки, ни фильтра.
  const divisionEnabled = useMemo(() => contractDivisionEnabled(contracts), [contracts])
  // Номер договора присваивает база (миграция 20270431); нет колонки — номер подставляет форма, как раньше.
  const numberAuto = !!numberColumns?.numberAuto
  // Вид договора (миграция 20270431): колонки нет — ни списка, ни видов в номерах.
  const kindsEnabled = !!numberColumns?.kinds
  // Почему пока нельзя сохранить договор и загрузить файл; пусто — можно. У ДС номер свой, их это не касается.
  const numberColumnsBlock = numberColumns?.failed
    ? `Не удалось проверить, как присваиваются номера договоров: ${numberColumns.text}. Пока это не проверено, сохранить договор и загрузить файл нельзя.`
    : numberColumns ? '' : 'Загрузка справочников…'
  const divisionOf = useCallback((doc) => contractDivisionOf(doc, docIndex.byId), [docIndex])
  const divisionFilterOn = divisionEnabled && filterDivisions.length > 0

  const passesDivision = useCallback(
    (c) => !divisionFilterOn || filterDivisions.includes(divisionOf(c) || NO_VOR_DIVISION),
    [divisionFilterOn, filterDivisions, divisionOf])

  // Строка проходит все фильтры, кроме контрагента и подразделения (hits — договоры, найденные поиском по их ДС): контрагенты в
  // списке и числа подразделений считаются без самих себя.
  const rowPassesFilters = useCallback((c, hits) => {
    const q = searchText.trim().toLowerCase()
    if (filterObjectIds.length > 0 && !filterObjectIds.includes(c.object_id)) return false
    if (filterLawyerId && shownLawyerId(c, employees) !== filterLawyerId) return false
    if (focusDoc && c.id !== focusDoc.id) return false
    if (q) {
      // У ДС ищем ещё и по основному договору: в реестре ДС его номер и ID —
      // главный ориентир, по которому документ и разыскивают.
      const root = c.root_contract_id ? docIndex.byId.get(c.root_contract_id) : null
      const hay = [
        ...contractParties(c).map(p => p.name),
        c.work_name,
        c.tenders?.work_description,
        c.tenders?.public_tender_number != null ? `тендер ${c.tenders.public_tender_number}` : '',
        c.contract_number,
        c.display_id != null ? String(c.display_id) : '',
        docIdSearchText(c, idIndex, q),
        root && root.id !== c.id ? root.contract_number : '',
        root && root.id !== c.id && root.display_id != null ? String(root.display_id) : '',
        c.notes,
        c.objects?.name,
      ].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q) && !hits.has(c.id)) return false
    }
    return true
  }, [filterObjectIds, filterLawyerId, focusDoc, searchText, employees, docIndex, idIndex])

  const filteredBeforeCounterparty = useMemo(
    () => tabContracts.filter(c => rowPassesFilters(c, dsSearchHits)),
    [tabContracts, rowPassesFilters, dsSearchHits])

  const filteredBeforeDivision = useMemo(() => {
    if (filterCounterpartyIds.length === 0) return filteredBeforeCounterparty
    const ids = new Set(filterCounterpartyIds)
    return filteredBeforeCounterparty.filter(c => hasCounterparty(c, ids))
  }, [filteredBeforeCounterparty, filterCounterpartyIds])

  // Контрагенты в списке — у кого есть документы при остальных фильтрах: выбрали объект — только его подрядчики.
  const counterpartyOptions = useMemo(
    () => counterpartyFilterOptions(filteredBeforeCounterparty.filter(passesDivision), filterCounterpartyIds, contracts, formerNames),
    [filteredBeforeCounterparty, passesDivision, filterCounterpartyIds, contracts, formerNames])

  const divisionCounts = useMemo(() => {
    if (!divisionEnabled) return null
    const counts = new Map()
    for (const c of filteredBeforeDivision) {
      const key = divisionOf(c) || NO_VOR_DIVISION
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return counts
  }, [divisionEnabled, filteredBeforeDivision, divisionOf])

  const filteredSortedContracts = useMemo(() => {
    const list = filteredBeforeDivision.filter(passesDivision)

    const dir = sortDir === 'asc' ? 1 : -1
    if (sortKey === 'number') {
      return [...list].sort((a, b) => compareDocNumbers(a, b, dir)
        || (a.contract_date || '').localeCompare(b.contract_date || ''))
    }
    const getVal = (c) => {
      switch (sortKey) {
        case 'counterparty': return (contractParties(c)[0]?.name || '').toLowerCase()
        case 'amount': return amountById.get(c.id) || 0
        case 'status': return c.status || ''
        case 'accepted': return c.accepted_date || ''
        case 'object':
        default: return (c.objects?.name || '').toLowerCase()
      }
    }
    return [...list].sort((a, b) => {
      const va = getVal(a), vb = getVal(b)
      let cmp
      if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb
      else cmp = String(va).localeCompare(String(vb), 'ru')
      if (cmp !== 0) return cmp * dir
      // вторичная сортировка — по объекту, затем дате договора (как в fetchContracts)
      const so = (a.objects?.name || '').localeCompare(b.objects?.name || '', 'ru')
      if (so !== 0) return so
      return (a.contract_date || '').localeCompare(b.contract_date || '')
    })
  }, [filteredBeforeDivision, passesDivision, sortKey, sortDir, amountById])

  const hasActiveFilters = !!(focusDoc || filterObjectIds.length || filterCounterpartyIds.length || filterLawyerId || searchText || divisionFilterOn)

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(key); setSortDir('asc') }
  }

  const resetFilters = () => {
    setFilterObjectIds([]); setFilterCounterpartyIds([]); setFilterLawyerId(''); setSearchText('')
    setFilterDivisions([]); setFocusDoc(null)
  }

  // Пагинация: считаем страницу от отфильтрованного/отсортированного списка.
  const totalCount = filteredSortedContracts.length
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize))
  const currentPage = Math.min(page, pageCount)
  const pageStart = (currentPage - 1) * pageSize
  const pagedContracts = filteredSortedContracts.slice(pageStart, pageStart + pageSize)
  const rangeFrom = totalCount === 0 ? 0 : pageStart + 1
  const rangeTo = Math.min(pageStart + pageSize, totalCount)
  // Страницы — по договорам, ДС к ним считаем отдельно.
  const nestedDsTotal = filteredSortedContracts.reduce((n, c) => n + nestedDsOf(c.id).length, 0)

  // Над таблицей — только итог («Показано … из …»), страницы и «Строк на странице» — один раз, под таблицей
  // (11.11.2026: раньше одна и та же полоса стояла и сверху, и снизу). Обычная функция-рендер.
  const renderPagination = (position) => (
    <div className={`registry-pagination is-${position}`}>
      {position === 'top' && (
        <span className="rp-info">
          Показано {rangeFrom}–{rangeTo} из {totalCount} {pluralContracts(totalCount)}
          {nestedDsTotal > 0 && <> · ДС к ним: {nestedDsTotal}</>}
        </span>
      )}
      {position === 'bottom' && (
      <div className="rp-controls">
        <label className="rp-size">
          Строк на странице:
          <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
            {[10, 25, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <div className="rp-pager">
          <button className="rp-btn" onClick={() => setPage(1)} disabled={currentPage <= 1} title="Первая">«</button>
          <button className="rp-btn" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={currentPage <= 1} title="Назад">‹</button>
          <span className="rp-page">Стр. {currentPage} из {pageCount}</span>
          <button className="rp-btn" onClick={() => setPage(p => Math.min(pageCount, p + 1))} disabled={currentPage >= pageCount} title="Вперёд">›</button>
          <button className="rp-btn" onClick={() => setPage(pageCount)} disabled={currentPage >= pageCount} title="Последняя">»</button>
        </div>
      </div>
      )}
    </div>
  )

  // При смене вкладки/фильтров/сортировки — на первую страницу и закрыть раскрытие. При открытии реестра ничего не сбрасываем: страница
  // и раскрытые договоры только что восстановлены из сохранённого вида (в том числе при двойном запуске эффектов в StrictMode), поэтому
  // сравниваем ключ вида с прежним, а не срабатываем на монтирование.
  const filtersKey = JSON.stringify([activeTab, scope, dept, focusDoc?.id ?? null, focusDoc?.dsId ?? null, filterObjectIds, filterCounterpartyIds, filterLawyerId, filterDivisions, searchText, sortKey, sortDir, pageSize])
  const lastFiltersKey = useRef(filtersKey)
  useEffect(() => {
    if (lastFiltersKey.current === filtersKey) return
    lastFiltersKey.current = filtersKey
    setPage(1)
    setRowToggled(new Set())
  }, [filtersKey])

  // Закрываем раскрытие при перелистывании страниц (при открытии — нет: раскрытые договоры восстановлены).
  const lastPage = useRef(page)
  useEffect(() => {
    if (lastPage.current === page) return
    lastPage.current = page
    setRowToggled(new Set())
  }, [page])

  // Вид реестра — в sessionStorage вкладки, под записью истории (см. initialView). Новая запись (вход из меню, ссылки) пишет свой вид и
  // вид прежней записи не трогает: «Назад» к ней вернёт её вид. Отбор одного документа (focusDoc, «Открыть в реестре») — часть вида.
  useEffect(() => {
    writeRegistryView(viewKey, entryKey, {
      searchText, filterObjectIds, filterCounterpartyIds, filterLawyerId, filterDivisions, activeTab, dept, page, pageSize, sortKey, sortDir,
      rowToggled: [...rowToggled],
      focusDoc: focusDoc ? { id: focusDoc.id, dsId: focusDoc.dsId ?? null, label: focusDoc.label || '' } : null,
    })
  }, [viewKey, entryKey, searchText, filterObjectIds, filterCounterpartyIds, filterLawyerId, filterDivisions, activeTab, dept, page, pageSize, sortKey, sortDir, rowToggled, focusDoc])

  // Объекты, контрагенты, юрист и отобранный документ из восстановленного вида, которых больше нет, из вида уходят — когда справочники
  // загружены: иначе реестр был бы пуст «по невидимому фильтру». Сотруднику объекта (siteStaff) объекты доступны только свои
  // (scopedObjectIds), а не весь справочник. Справочник, который ещё не пришёл, поле не трогает.
  useEffect(() => {
    if (!contractsLoaded) return
    const objectIds = objects.length > 0
      ? new Set(objects.filter((o) => !siteStaff || scopedObjectIds.includes(o.id)).map((o) => o.id))
      : null
    const pruned = pruneRegistryView(
      { ...defaultRegistryView(), filterObjectIds, filterCounterpartyIds, filterLawyerId, focusDoc },
      {
        objectIds,
        counterpartyIds: new Set(contracts.flatMap((c) => contractParties(c).map((p) => String(p.id)))),
        lawyerIds: employees.size > 0 ? new Set(contracts.map((c) => shownLawyerId(c, employees)).filter(Boolean)) : null,
        docIds: new Set(contracts.map((c) => c.id)),
      },
    )
    if (pruned.filterObjectIds.length !== filterObjectIds.length) setFilterObjectIds(pruned.filterObjectIds)
    if (pruned.filterCounterpartyIds.length !== filterCounterpartyIds.length) setFilterCounterpartyIds(pruned.filterCounterpartyIds)
    if (pruned.filterLawyerId !== filterLawyerId) setFilterLawyerId(pruned.filterLawyerId)
    if (focusDoc && !pruned.focusDoc) setFocusDoc(null)
  }, [contractsLoaded, contracts, objects, employees, filterObjectIds, filterCounterpartyIds, filterLawyerId, focusDoc, siteStaff, scopedObjectIds])

  // «Открыть в реестре» из окна заявки ДП/ДС (решение пользователя 24.11.2026): /contracts/registry?id=<ID документа>. Документ
  // показывается при любых прежних фильтрах: отдел «ОС и ГО», статусы — все (удалённый — «Удаленные»), отбор — одна строка
  // (focusDoc, плашка «… ID N ×» в панели снимает его); договор — своей строкой, ДС — под своим договором (ДС без договора —
  // своей строкой). Договор с ДС раскрываем, у ДС подсвечена строка в списке (focusDoc.dsId), к строке прокручиваем, когда фильтры
  // применились (эффект ниже — после сброса раскрытия выше, иначе тот закрыл бы её). Договор без ДС не раскрывается: к нему только
  // прокрутка.
  const [openTarget, setOpenTarget] = useState(null) // { rowId, dsId }
  const [scrollTarget, setScrollTarget] = useState(null) // { rowId, dsId } — прокрутить после перерисовки раскрытой строки
  useEffect(() => {
    const raw = (searchParams.get('id') || '').trim()
    if (!raw || !contractsLoaded) return
    setSearchParams(prev => { const next = new URLSearchParams(prev); next.delete('id'); return next }, { replace: true })
    // Ссылки портала несут сквозной ID; набранный руками вид 131.1 тоже понимаем.
    const { doc } = resolveDocId(raw, idIndex)
    if (!doc) {
      alert(`Документ ID ${raw} в реестре не найден: он удалён насовсем или относится не к вашим объектам.`)
      return
    }
    const isDs = doc.record_type !== DOC_TYPE.CONTRACT
    const root = isDs ? contracts.find(c => c.id === (doc.root_contract_id || doc.parent_contract_id)) : doc
    // ДС — строка его договора (удалённое ДС и ДС удалённого договора тоже: registryRows ставит их под договор); ДС без
    // договора — своя строка.
    const row = root || doc
    resetFilters()
    setDept('all')
    // Вкладка — по самому документу: удалённый — «Удаленные», остальные — все статусы.
    setActiveTab(doc.deleted_at ? 'deleted' : 'all')
    const dsId = row.id === doc.id ? null : doc.id
    setFocusDoc({ id: row.id, dsId, label: `${isDs ? 'ДС' : 'Договор'} ID ${docIdLabel(doc, idIndex)}` })
    setPage(1)
    setOpenTarget({ rowId: row.id, dsId })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, contractsLoaded])
  useEffect(() => {
    if (!openTarget) return
    const { rowId, dsId } = openTarget
    setOpenTarget(null)
    if (!pagedContracts.some(c => c.id === rowId)) return
    // Раскрыта ли строка сама (найдена поиском по своим ДС, показана ради них) — тогда отметка не нужна (isRowOpen — «или-или»).
    const autoOpen = dsSearchHits.has(rowId) || tabView.context.has(rowId)
    setRowToggled(autoOpen || !hasDs(rowId) ? new Set() : new Set([rowId]))
    setScrollTarget({ rowId, dsId })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTarget])
  // Строка ДС рисуется только в раскрытом договоре, поэтому прокручиваем не сразу, а после перерисовки, в которой раскрытие применено.
  useEffect(() => {
    if (!scrollTarget) return
    const { rowId, dsId } = scrollTarget
    setScrollTarget(null)
    const target = (dsId && document.querySelector(`[data-ds-row="${dsId}"]`)) || document.querySelector(`[data-doc-row="${rowId}"]`)
    target?.scrollIntoView({ block: 'center' })
  }, [scrollTarget])

  // Заголовок с сортировкой по клику (не вложенный компонент — обычная функция-рендер)
  const sortableTh = (col, label, style) => (
    <th
      style={style}
      className={`th-sortable th-col-${col} ${sortKey === col ? 'th-sorted' : ''}`}
      onClick={() => toggleSort(col)}
      title="Сортировать"
    >
      <span className="th-label">{label}</span>
      <span className="sort-ind" aria-hidden>{sortKey === col ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
    </th>
  )

  const handleInputChange = (e) => {
    const { name, value } = e.target
    setFormData(prev => ({ ...prev, [name]: value }))
  }

  // Добавляет контрагента в список сторон (повторный клик — убирает). Поле поиска очищается,
  // список остаётся открытым, чтобы можно было сразу добавить следующую сторону.
  const handleSelectCounterparty = (id) => {
    setFormCounterpartyIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
    setCounterpartySearch('')
  }

  const handleRemoveCounterparty = (id) => {
    setFormCounterpartyIds(prev => prev.filter(x => x !== id))
  }

  // Унаследованный снимок условий для нового ДС: актуальные значения ветки.
  // У ДС на дополнительные работы сумма своя — она не наследуется, иначе новая
  // ветка молча повторила бы стоимость договора.
  // selfId — редактируемый документ: обход условий ветки останавливается на нём,
  // иначе снимок «до изменения» включил бы изменения самого этого ДС.
  const inheritedSnapshot = useCallback((type, parent, selfId = null) => {
    if (!parent) return null
    const eff = effectiveValues(parent, docIndex, { stopAt: selfId })
    const snapshot = {}
    OVERRIDABLE_FIELDS.forEach((f) => {
      snapshot[f] = f === 'amount_includes_vat' ? eff[f] !== false : (eff[f] ?? '')
    })
    if (type === DOC_TYPE.EXTRA) { snapshot.contract_amount = ''; snapshot.gp_amount = '' }
    return snapshot
  }, [docIndex])

  // «Создать ДС» из строки реестра или из карточки: тип по умолчанию — изменение
  // ВОР, родителя подбираем по правилам (вершина ветки), объект и стороны берём
  // из основного договора.
  // own — уже набранные в этой форме № и дата ДС: смена изменяемого документа их не стирает.
  const handleAddAmendment = (target, type = DOC_TYPE.CHANGE, own = null) => {
    ensureFormRefs()
    const plan = planAmendment(type, target, docIndex)
    if (!plan.ok) { alert(labelDocIds(plan.reason, docIndex)); return }
    const parent = plan.parent
    const root = docIndex.byId.get(parent.root_contract_id) || parent
    const snapshot = inheritedSnapshot(type, parent)
    setEditingContract(null)
    setAmendmentTarget(target)
    setAmendmentInherited(snapshot)
    setFormData({
      ...EMPTY_FORM,
      ...snapshot,
      record_type: type,
      parent_contract_id: parent.id,
      object_id: root.object_id || '',
      // Пусто = тендер договора (docTender): смена тендера в договоре сразу видна у его ДС.
      tender_id: '',
      handled_by_us: !!root.handled_by_us,
      // Юрист договора — если он действующий юрист ОСП (заблокированного база назначить не даст).
      responsible_user_id: shownLawyerId(root, employees),
      status: 'new_request',
      ...own,
    })
    setFormCounterpartyIds(contractParties(root).map(p => p.id))
    setCounterpartySearch('')
    setFormAttachments(new Set())
    setShowModal(true)
  }

  // Кнопка «Создать ДС» в карточке договора ведёт сюда: форма живёт в реестре,
  // поэтому документ-цель передаётся адресом (?ds=<ID документа>).
  useEffect(() => {
    const targetId = searchParams.get('ds')
    if (!targetId || contracts.length === 0) return
    const target = docIndex.byDisplayId.get(Number(targetId))
    const type = searchParams.get('ds_type') === DOC_TYPE.EXTRA ? DOC_TYPE.EXTRA : DOC_TYPE.CHANGE
    setSearchParams({}, { replace: true })
    if (target) handleAddAmendment(target, type)
    else alert(`Документ ID ${targetId} не найден в реестре`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, contracts, docIndex])

  // Контрагента договора сменили: его ДС и заявки с прежним контрагентом — по вопросу, вместе с ним. Сам договор уже записан,
  // поэтому сбой здесь — сообщение, а не отказ формы.
  const followPartyChange = async (before, afterId) => {
    const beforeId = before.counterparty_id
    if (!beforeId || !afterId || beforeId === afterId) return
    try {
      const followers = await findPartyFollowers(before.id, beforeId)
      if (followersCount(followers) === 0) return
      const beforeName = partyLabel(contractParties(before)[0])
      const afterName = partyLabelById(formCounterpartyIds[0])
      if (!window.confirm(`Контрагент договора: ${beforeName} → ${afterName}.\n\nС прежним контрагентом остались:\n${followersText(followers)}\n\nСменить контрагента и в них?`)) return
      const { failed } = await movePartyFollowers(followers, {
        before: beforeId, after: afterId, beforeName, afterName, actorName: userProfile?.full_name,
      })
      if (failed.length > 0) alert(`Договор сохранён, но контрагент сменился не везде:\n${failed.map(f => `• ${f}`).join('\n')}`)
    } catch (error) {
      console.error('Связанные документы договора:', error.message)
      alert(`Договор сохранён, но не удалось проверить его ДС и заявки: ${error.message}`)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    const isDsForm = formData.record_type !== DOC_TYPE.CONTRACT
    let parentDoc = null
    if (isDsForm) {
      // Те же правила, что в триггере БД: проверяем до запроса, чтобы человек
      // увидел понятную причину, а не текст исключения Postgres.
      parentDoc = docIndex.byId.get(formData.parent_contract_id)
      if (!parentDoc) {
        alert('Для ДС нужно указать изменяемый документ')
        return
      }
      if (!editingContract) {
        const plan = planAmendment(formData.record_type, amendmentTarget || parentDoc, docIndex)
        if (!plan.ok) { alert(labelDocIds(plan.reason, docIndex)); return }
        if (plan.parent.id !== parentDoc.id) {
          alert(`Ветка уже изменена: новое соглашение создаётся к документу ID ${docIdLabel(plan.parent, docIndex)}`)
          return
        }
      }
    }
    // Колонки номера и вида не проверены — договор не сохраняем (кнопка формы в это время тоже выключена).
    if (!isDsForm && numberColumnsBlock) return
    // Объект выбирается кастомным пикером (не <select required>), поэтому проверяем сами.
    if (!formData.object_id) {
      alert('Выберите объект работ')
      return
    }
    // ДС — часть договора: сторона, которой в договоре нет, — почти всегда одноимённая компания, выбранная по ошибке.
    const rootDoc = isDsForm ? docIndex.byId.get(parentDoc.root_contract_id) || parentDoc : null
    const rootParties = rootDoc ? contractParties(rootDoc) : []
    if (rootParties.length > 0 && formCounterpartyIds[0] && !rootParties.some(p => p.id === formCounterpartyIds[0])
        && !window.confirm(`Договор ID ${rootDoc.display_id} заключён с другим контрагентом: ${rootParties.map(partyLabel).join(', ')}.\n`
          + `В ДС выбран: ${partyLabelById(formCounterpartyIds[0])}.\n\nВсё равно сохранить?`)) return
    // Номер по схеме, набранный вручную: не тот код, не по порядку, уже выдавался — одно окно подтверждения.
    // Подставленный формой номер не переспрашиваем; занятый номер база всё равно не примет.
    const typedNumber = formData.contract_number.trim()
    // Номер выдаст база: новый договор, где свой номер не вписан, стёрт или это «б/н» (для базы — пустой), и «Присвоить» у внесённого.
    // Показанный номер — предварительный.
    const baseAssigns = !isDsForm && numberAuto && (editingContract ? assignActive : !numberTypable || !numberManual || !fullNumberKey(typedNumber))
    const autoAssigned = !baseAssigns && !isDsForm && !editingContract && numbering.supported && !numberManual
      && !!schemeNumber && typedNumber === schemeNumber
    if (!isDsForm && !baseAssigns && numbering.supported && typedNumber && !autoAssigned) {
      const warnings = manualNumberWarnings({
        number: typedNumber, object: formObject, counters: numbering.counters,
        ownNumber: editingContract?.contract_number ?? null,
        ...(kindsEnabled ? { kind: formData.contract_kind } : {}),
      })
      if (warnings.length && !window.confirm(`Номер ${typedNumber}:\n\n${warnings.map(w => `• ${w}`).join('\n')}\n\nСохранить с этим номером?`)) return
    }
    try {
      // Подразделение — только у договора и только если колонка уже есть (миграция 20261112): без неё
      // PostgREST отказал бы во всей записи. У ДС колонку не трогаем — они берут подразделение договора.
      // Юрист — только если выбран или изменён: колонки до миграции 20270226 нет, а скрытого (заблокированного) юриста форма не
      // показывала и стирать его не должна.
      // Вид — только у договора и только если колонка есть; у внесённого — только изменённый: чужую правку вида не затираем.
      const { division, contract_kind: kind, [LAWYER_FIELD]: lawyerId, ...formFields } = formData
      const sendKind = kindsEnabled && !isDsForm && (!editingContract || (kind || null) !== (editingContract.contract_kind || null))
      const lawyerBefore = editingContract ? shownLawyerId(editingContract, employees) : ''
      const payload = {
        ...formFields,
        ...(divisionEnabled && !isDsForm ? { division: division || null } : {}),
        ...(sendKind ? { contract_kind: kind || null } : {}),
        ...((lawyerId || '') !== lawyerBefore ? { [LAWYER_FIELD]: lawyerId || null } : {}),
        // Основной контрагент = первая сторона; остальные — в contract_counterparties.
        counterparty_id: formCounterpartyIds[0] || null,
        object_id: formData.object_id || null,
        tender_id: formData.tender_id || null,
        // Изменяемый документ: у договора всегда пусто, у ДС обязателен.
        parent_contract_id: isDsForm ? formData.parent_contract_id : null,
        // Что именно ДС меняет — сравнением с унаследованным снимком (та же
        // логика, что и в Excel-импорте). Если снимка нет (родитель недоступен),
        // список НЕ трогаем: пустой массив стёр бы смысл уже сохранённого ДС.
        ...(isDsForm
          ? (amendmentInherited ? { changed_fields: collectChangedFields(amendmentInherited, formData) } : {})
          : { changed_fields: [] }),
        // Пустые даты → NULL (иначе Postgres: invalid input syntax for type date: "").
        contract_date: formData.contract_date || null,
        work_start_date: formData.work_start_date || null,
        work_end_date: formData.work_end_date || null,
        accepted_date: formData.accepted_date || null,
        signed_date: formData.signed_date || null,
        warranty_retention_percent: formData.warranty_retention_percent === '' ? null : formData.warranty_retention_percent,
        // Сумма необязательна — считается из ПСДЦ; пустое поле = NULL.
        contract_amount: formData.contract_amount === '' ? null : formData.contract_amount,
        // Сумма генподряда (ДГП) — тоже необязательна; наценка считается в UI.
        gp_amount: formData.gp_amount === '' ? null : formData.gp_amount,
        handled_by_us: !!formData.handled_by_us,
        vat_rate: formData.vat_rate === '' ? null : formData.vat_rate,
        currency: formData.currency || 'RUB',
        amount_includes_vat: formData.amount_includes_vat !== false,
        // Пустая строка → NULL. Повтор номера договора не принимает база (до миграции 20270431 — только номера по схеме).
        // «Присвоить»: прежний номер отправляется вместе с просьбой — на эту колонку смотрят триггеры сверки с Signal.
        contract_number: baseAssigns ? editingContract?.contract_number ?? null : typedNumber || null,
        ...(baseAssigns && editingContract ? { number_source: 'assign' } : {}),
      }
      // Номер внесённого документа отправляется, только если его изменили в форме или нажато «Присвоить»: открытая форма не должна
      // стирать номер, который тем временем присвоили коллега или база.
      if (editingContract && !baseAssigns && typedNumber === String(editingContract.contract_number ?? '').trim()) delete payload.contract_number

      const docWord = isDsForm ? DOC_TYPE_LABEL[formData.record_type] : 'договор'
      let contractId = editingContract?.id
      let savedDisplayId = editingContract?.display_id ?? null
      if (editingContract) {
        // «Присвоить»: открытая форма могла отстать — настоящий прежний номер читаем перед записью.
        let numberBefore = null
        if (baseAssigns) {
          const { data: current, error: readError } = await db.from('contracts').select('contract_number').eq('id', editingContract.id).single()
          if (readError) throw readError
          numberBefore = current.contract_number
        }
        const write = db.from('contracts').update(payload).eq('id', editingContract.id)
        const { data, error } = await (baseAssigns ? write.select('id, contract_number').single() : write)
        if (error) throw error
        const assigned = baseAssigns ? data?.contract_number : null
        // Номер по схеме, который у договора уже есть, база оставляет: тогда присвоения не было.
        const issued = !!assigned && assigned !== numberBefore
        const numberChange = issued ? `. Номер: ${numberBefore || '—'} → ${assigned} (присвоен по схеме объекта)` : ''
        if (issued && schemeNumber && assigned !== schemeNumber) alert(`Договору присвоен номер ${assigned}: ${schemeNumber} успел получить другой договор.`)
        else if (assigned && !issued && assigned !== editingContract.contract_number) alert(`У договора уже есть номер ${assigned} — он остался.`)
        const partyBefore = editingContract.counterparty_id || null
        const partyChange = partyBefore !== payload.counterparty_id
          ? `. Контрагент: ${partyLabel(contractParties(editingContract)[0])} → ${partyLabelById(formCounterpartyIds[0])}` : ''
        const kindChange = sendKind
          ? `. Вид договора: ${kindLabel(editingContract.contract_kind) || '—'} → ${kindLabel(kind) || '—'}` : ''
        await logContractEvent(contractId, 'field_updated', { description: `Обновлены данные документа (${docWord})${partyChange}${kindChange}${numberChange}` })
      } else {
        let { data, error } = await db.from('contracts').insert([payload]).select('id, display_id, contract_number').single()
        // Подставленный номер успел взять другой договор (коллега сохранил раньше): база отказала по уникальности —
        // берём следующий по свежему счётчику и сохраняем ещё раз, человеку говорим, какой номер получился.
        let reassigned = null
        if (error && autoAssigned && isSchemeNumberTaken(error)) {
          const fresh = await refreshNumbering()
          const retry = fresh.supported ? nextContractNumber(formObject, fresh.counters) : null
          if (retry && retry.number !== payload.contract_number) {
            reassigned = { from: payload.contract_number, to: retry.number }
            payload.contract_number = retry.number
            ;({ data, error } = await db.from('contracts').insert([payload]).select('id, display_id, contract_number').single())
          }
        }
        if (error) throw error
        // Для «Истории» и сообщений — номер из ответа базы: она могла выдать свой.
        payload.contract_number = data?.contract_number || null
        if (baseAssigns && schemeNumber && payload.contract_number && payload.contract_number !== schemeNumber) {
          reassigned = { from: schemeNumber, to: payload.contract_number }
        }
        if (reassigned) alert(`Номер ${reassigned.from} успел получить другой договор — этому договору присвоен ${reassigned.to}.`)
        contractId = data?.id
        savedDisplayId = data?.display_id ?? null
        const numberPart = payload.contract_number ? ` № ${payload.contract_number}` : ' (без номера)'
        await logContractEvent(contractId, 'created', {
          description: isDsForm
            ? `Создано ${docWord}${numberPart} к документу ID ${parentDoc?.display_id}`
            : `Создан договор${numberPart}`,
        })
        // В истории изменяемого документа тоже остаётся след — иначе связь видна
        // только со стороны ДС.
        if (isDsForm && parentDoc) {
          await logContractEvent(parentDoc.id, 'field_updated', {
            description: `Создано ${docWord}${numberPart}, ID ${data?.display_id ?? '—'}`,
          })
        }
      }

      if (contractId) {
        // ТОЛЬКО при создании: стандартные приложения объекта становятся строками
        // «Приложений к Договору» — подтягивается лишь наименование, остальное
        // (ответственный, статус, примечание) юристы заполняют вручную.
        // При редактировании договора строки не трогаем — их уже ведут юристы.
        if (!editingContract) {
          const seedRows = availableAttachments
            .filter(a => formAttachments.has(a.id))
            .map((a, i) => ({
              contract_id: contractId,
              parent_id: null,
              appendix_number: null,   // авто-нумерация
              number_manual: false,
              name: a.name,
              sort_order: (i + 1) * 10,
            }))
          if (seedRows.length > 0) {
            const { error: apErr } = await db.from('contract_appendices').insert(seedRows)
            if (apErr) throw apErr
          }
        }

        // Стороны договора: полностью перезаписываем (порядок = sort_order).
        await db.from('contract_counterparties').delete().eq('contract_id', contractId)
        const cpRows = formCounterpartyIds.map((counterparty_id, i) => ({
          contract_id: contractId,
          counterparty_id,
          sort_order: i,
        }))
        if (cpRows.length > 0) {
          const { error: ccErr } = await db.from('contract_counterparties').insert(cpRows)
          if (ccErr) throw ccErr
        }
      }

      if (editingContract && !isDsForm) await followPartyChange(editingContract, payload.counterparty_id)

      const savedRoot = parentDoc ? docIndex.byId.get(parentDoc.root_contract_id) || parentDoc : null
      const savedLabel = docIdText({ contract_number: typedNumber, ...payload, display_id: savedDisplayId }, savedRoot?.display_id)
      setShowModal(false)
      setEditingContract(null)
      setAmendmentTarget(null)
      setAmendmentInherited(null)
      setFormData({ ...EMPTY_FORM, status: STATUS_OPTIONS.some(s => s.value === activeTab) ? activeTab : 'new_request' })
      setFormCounterpartyIds([])
      setCounterpartySearch('')
      setFormAttachments(new Set())
      fetchContracts()
      // Сверка с Signal по снимку — после сохранения, не дожидаясь ответа и не задерживая форму (Р8).
      checkSignalAfterSave(contractId, `Документ сохранён${savedDisplayId != null ? ` (ID ${savedLabel})` : ''}`)
    } catch (error) {
      if (!isDsForm && isNumberRepeat(error)) {
        // Полный номер не повторяется (миграция 20270431): у какого договора он уже есть, говорит база.
        alert(labelDocIds(error.message, idIndex) + (schemeNumber ? `. Следующий номер по схеме: ${schemeNumber}` : ' — укажите другой'))
        if (!numbering.missing) refreshNumbering()
        return
      }
      if (!isDsForm && isSchemeNumberTaken(error) && parseContractNumber(formData.contract_number)) {
        // Номер по схеме не повторяется (уникальность в базе) — называем, у какого договора он уже есть.
        const key = numberKey(formData.contract_number)
        const owner = contracts.find(c => c.id !== editingContract?.id && c.record_type === DOC_TYPE.CONTRACT && numberKey(c.contract_number) === key)
        alert(`Номер ${formData.contract_number.trim()} уже есть у ${owner ? `договора ID ${owner.display_id}${owner.deleted_at ? ' (в «Удалённых»)' : ''}` : 'другого договора'}. `
          + 'Номера по схеме не повторяются — укажите другой номер'
          + (schemeNumber ? ` или подставьте следующий: ${schemeNumber}.` : '.'))
        if (!numbering.missing) refreshNumbering()
        return
      }
      console.error('Ошибка сохранения договора:', error.message)
      alert(labelDocIds(contractLawyerSaveError(error), idIndex))
      // Кода у объекта уже нет (сняли, пока форма открыта): перечитываем объекты — «Присвоить» уходит, подпись называет причину.
      if (/^Номер не присвоен/.test(error.message)) { setNumberAssign(false); fetchObjects() }
      // Номер изменили, пока форма открыта: перечитываем реестр, набранное в форме остаётся, кроме номера. «Присвоить» нажимают,
      // отказываясь от набранного в поле, поэтому оно возвращается к прежнему — и повторное сохранение чужой номер не трогает.
      if (/^Номер договора уже изменили/.test(error.message)) {
        setNumberAssign(false)
        setFormData(prev => ({ ...prev, contract_number: editingContract?.contract_number || '' }))
        fetchContracts()
      }
    }
  }

  const handleEditContract = (contract) => {
    // Списки контрагентов и тендеров могли ещё не подгрузиться в простое.
    ensureFormRefs()
    // Номер договора по схеме: «Подставить» и проверка набранного номера смотрят счётчики.
    if ((contract.record_type || 'dp') === DOC_TYPE.CONTRACT && !numbering.missing) refreshNumbering()
    setNumberManual(true)
    setNumberAssign(false)
    setKindAsked(false)
    setEditingContract(contract)
    // Для ДС держим тот же унаследованный снимок — при сохранении по нему
    // пересчитывается список изменяемых полей.
    const parent = contract.parent_contract_id ? docIndex.byId.get(contract.parent_contract_id) : null
    setAmendmentTarget(parent || null)
    setAmendmentInherited(parent ? inheritedSnapshot(contract.record_type, parent, contract.id) : null)
    setFormData({
      record_type: contract.record_type || 'dp',
      contract_kind: contract.contract_kind || '',
      parent_contract_id: contract.parent_contract_id || '',
      contract_number: contract.contract_number || '',
      contract_date: contract.contract_date || '',
      object_id: contract.object_id || '',
      // Через ?? — нулевая сумма это значение, а не «не заполнено»: с `||` она
      // превращалась в пустое поле и у ДС считалась изменением условий.
      contract_amount: contract.contract_amount ?? '',
      gp_amount: contract.gp_amount ?? '',
      handled_by_us: !!contract.handled_by_us,
      currency: contract.currency || 'RUB',
      vat_rate: contract.vat_rate ?? '',
      amount_includes_vat: contract.amount_includes_vat !== false,
      warranty_retention_percent: contract.warranty_retention_percent ?? '',
      warranty_retention_period: contract.warranty_retention_period || '',
      work_start_date: contract.work_start_date || '',
      work_end_date: contract.work_end_date || '',
      accepted_date: contract.accepted_date || '',
      signed_date: contract.signed_date || '',
      warranty_period: contract.warranty_period || '',
      status: contract.status || 'new_request',
      tender_id: contract.tender_id || '',
      work_name: contract.work_name || '',
      responsible_user_id: shownLawyerId(contract, employees),
      notes: contract.notes || '',
      gen_director_name: contract.gen_director_name || '',
      phone: contract.phone || '',
      email: contract.email || '',
      bsm: contract.bsm || '',
      comments: contract.comments || '',
      division: contract.division || '',
    })
    setFormCounterpartyIds(contractParties(contract).map(p => p.id))
    setCounterpartySearch('')
    setShowModal(true)
  }

  // Task 183: soft delete (любой пользователь) — переносит в «Удалённые»
  const handleSoftDeleteContract = async (id, contractNumber) => {
    if (!window.confirm(`Перенести договор ${contractLabel(contractNumber)} в «Удалённые»?`)) return
    try {
      const { error } = await db
        .from('contracts')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', id)
      if (error) throw error
      await logContractEvent(id, 'soft_deleted', { description: `Договор ${contractLabel(contractNumber)} перенесён в «Удалённые»` })
      fetchContracts()
    } catch (error) {
      console.error('Ошибка удаления договора:', error.message)
      alert('Ошибка удаления: ' + labelDocIds(error.message, idIndex))
    }
  }

  // Task 183: восстановить из «Удалённых»
  const handleRestoreContract = async (id, contractNumber) => {
    try {
      const { error } = await db
        .from('contracts')
        .update({ deleted_at: null })
        .eq('id', id)
      if (error) throw error
      await logContractEvent(id, 'restored', { description: `Договор ${contractLabel(contractNumber)} восстановлен из «Удалённых»` })
      fetchContracts()
    } catch (error) {
      console.error('Ошибка восстановления договора:', error.message)
      alert('Ошибка: ' + labelDocIds(error.message, idIndex))
    }
  }

  // Task 183: безвозвратное удаление — только для администратора, из вкладки «Удалённые»
  const handleHardDeleteContract = async (id, contractNumber) => {
    if (!isAdmin) {
      alert('Безвозвратное удаление доступно только администратору.')
      return
    }
    if (!window.confirm(`Безвозвратно удалить договор ${contractLabel(contractNumber)}? Это действие нельзя отменить.`)) return
    try {
      // Понятийные соглашения не удаляются каскадом (s3_documents.owner_id — свободный UUID) — сносим явно, иначе останутся
      // orphan-файлы в S3 после удаления договора. Реестр понятийные соглашения не грузит (они — в карточке договора), поэтому
      // файлы читаем здесь, до удаления. Не прочитались — договор НЕ удаляется: иначе файлы остались бы в S3 без договора и без
      // возможности их потом найти; человеку — сообщение, удаление можно повторить.
      const { data: caRows, error: caError } = await db
        .from('s3_documents')
        .select('id, owner_id, file_name, s3_key, mime_type, size_bytes, created_at')
        .eq('owner_type', 'contract')
        .eq('doc_category', 'concept_agreement')
        .eq('owner_id', id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
      if (caError) {
        console.warn('Не удалось прочитать понятийные соглашения перед удалением:', caError.message)
        alert('Не удалось проверить файлы понятийного соглашения — договор не удалён. Повторите удаление.')
        return
      }
      const caDocs = caRows || []
      const { error } = await db.from('contracts').delete().eq('id', id)
      if (error) throw error
      for (const d of caDocs) {
        if (d?.id && d?.s3_key) { try { await deleteDocument(d) } catch { /* best effort */ } }
      }
      fetchContracts()
    } catch (error) {
      console.error('Ошибка безвозвратного удаления:', error.message)
      alert('Ошибка удаления: ' + labelDocIds(error.message, idIndex))
    }
  }

  const computeNextContractNumber = async () => {
    try {
      // Постранично: обычный select отдаёт максимум 1000 строк, и после тысячного
      // договора «следующий номер» начал бы считаться по случайной части реестра
      // и предлагать уже занятые номера.
      const data = await fetchAllRows((from, to) => db
        .from('contracts')
        .select('contract_number')
        .is('deleted_at', null)
        .order('id', { ascending: true })
        .range(from, to))
      const max = (data || []).reduce((acc, row) => {
        const n = parseInt(String(row.contract_number || '').trim(), 10)
        return Number.isInteger(n) && n > acc ? n : acc
      }, 0)
      return String(max + 1)
    } catch (err) {
      console.error('Не удалось подобрать следующий номер договора:', err.message)
      return ''
    }
  }

  const handleAddNew = async () => {
    ensureFormRefs()
    setEditingContract(null)
    setAmendmentTarget(null)
    setAmendmentInherited(null)
    // С нумерацией по объектам номер подставит форма, когда выбран объект (эффект ниже). Без неё (миграции 20270110
    // нет) — прежний «следующий номер» по всему реестру.
    const scheme = numbering.missing ? numbering : await refreshNumbering()
    const nextNumber = scheme.missing ? await computeNextContractNumber() : ''
    const status = STATUS_OPTIONS.some(s => s.value === activeTab) ? activeTab : 'new_request'
    setNumberManual(false)
    setNumberAssign(false)
    setKindAsked(false)
    setFormData({ ...EMPTY_FORM, contract_number: nextNumber, status })
    setFormCounterpartyIds([])
    setCounterpartySearch('')
    setShowModal(true)
  }

  const handleStatusChange = async (contractId, newStatus) => {
    const contract = contracts.find(c => c.id === contractId)
    const res = await saveContractStatus({
      contractId,
      status: newStatus,
      oldStatus: contract?.status,
      actorName: userProfile?.full_name,
    })
    if (!res.ok) {
      alert(labelDocIds(res.message, idIndex))
      return
    }
    fetchContracts()
  }

  // Задача 391: инлайн-правка поля договора прямо в таблице (юрист, даты, примечание).
  // Плашки «Estimat» в реестре нет (10.12.2026, владелец): отметка в базе (миграция 20261211) не тронута.
  // Пути документа (папка, Signal, Larix.CPM) с 18.12.2026 правятся только в карточке договора; здесь — юрист, «Принят в работу» и
  // подразделение. Запись и «История» — services/contractFields (общие с карточкой договора). Возвращает false, если не
  // сохранилось (сообщение уже показано).
  const handleInlineField = async (contractId, field, rawValue) => {
    const contract = contracts.find(c => c.id === contractId)
    const res = await saveContractField({
      contractId,
      field,
      value: rawValue,
      contract,
      employees,
      actorName: userProfile?.full_name,
      onSaved: (value) => setContracts(prev => prev.map(c => c.id === contractId ? { ...c, [field]: value } : c)),
    })
    if (!res.ok) {
      alert(labelDocIds(res.message, idIndex))
      return false
    }
    return true
  }

  // Управление приложениями
  const handleOpenAttachmentsModal = () => {
    setShowAttachmentsModal(true)
    if (!attachmentsObjectId && objects.length > 0) {
      setAttachmentsObjectId(objects[0].id)
      fetchObjectAttachments(objects[0].id)
    } else if (attachmentsObjectId) {
      fetchObjectAttachments(attachmentsObjectId)
    }
  }

  const handleAttachmentsObjectChange = (e) => {
    const id = e.target.value
    setAttachmentsObjectId(id)
    fetchObjectAttachments(id)
  }

  const isDeletedTab = activeTab === 'deleted'
  // Набор колонок подбираем по ФАКТИЧЕСКОЙ ширине места под таблицу, а не по
  // ширине окна: на 2К-мониторе Windows масштабирует изображение (125-150%), у
  // браузера свой зум, слева меню —медиа-запрос по окну во всём этом промахивается.
  //
  // Десять колонок читаемы примерно от 1240px. Ниже убираем две служебные:
  // порядковый номер строки и «Принят в работу» (дата остаётся в карточке
  // договора). Именно НЕ РЕНДЕРИМ, а не прячем стилями: у таблицы
  // table-layout: fixed с <colgroup>, и скрытая через CSS ячейка оставляет
  // колонку — шапка и данные разъезжаются на одну позицию.
  // Пока не измерили (первый кадр) — полный набор, чтобы на широком экране не
  // мигало.
  const [tableAreaRef, narrowView] = useElementNarrowerThan(1240)
  // Переключатель «Компактный вид» в шапке (18.12.2026, владелец): включён — нет столбцов «Статус», «Юрист» и «Принят в
  // работу», место отдано договору, контрагенту и работам. По умолчанию включён; выбор запоминается в браузере (ключ
  // contracts-compact), прежний ключ кнопки «Скрыть столбцы» убирается. На телефоне таблицы нет — переключателя тоже.
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(COMPACT_STORAGE_KEY) !== '0' } catch { return true }
  })
  useEffect(() => {
    try { localStorage.removeItem(OLD_COMPACT_STORAGE_KEY) } catch { /* noop */ }
  }, [])
  const changeCompact = (next) => {
    setCompact(next)
    try { localStorage.setItem(COMPACT_STORAGE_KEY, next ? '1' : '0') } catch { /* noop */ }
    // Сортировка по столбцу, который вид убирает («Статус», «Принят в работу»), невидима: сразу — по умолчанию, не ждём эффекта ниже.
    if (!sortableKeys({ showStatus: !next, showAcceptedDate: !narrowView && !next }).includes(sortKey)) {
      setSortKey(DEFAULT_SORT.sortKey)
      setSortDir(DEFAULT_SORT.sortDir)
    }
  }
  // Набор столбцов — один на <col>, <th>, <td> и colSpan (tableColCount): так шапка и данные не расходятся. Четыре набора
  // ширин (полный, компактный, узкий, узкий + компактный) — в ContractRegistryPolish.css.
  const showRowNumber = !narrowView
  const showStatus = !compact
  const showLawyer = !compact
  const showAcceptedDate = !narrowView && !compact
  // Столбца, по которому идёт сортировка, в таблице нет (компактный вид, узкое место < 1240, восстановленный вид) — заголовка не видно и
  // порядок строк необъясним: возвращаем сортировку по умолчанию.
  useEffect(() => {
    if (sortableKeys({ showStatus, showAcceptedDate }).includes(sortKey)) return
    setSortKey(DEFAULT_SORT.sortKey)
    setSortDir(DEFAULT_SORT.sortDir)
  }, [sortKey, showStatus, showAcceptedDate])
  // Столбца «План. подписания» нет (10.12.2026, владелец): плановая дата и «Просрочено» — в карточке договора (вкладка «Работа юриста») и в карточке телефона.
  const tableColCount = 10
    - (showRowNumber ? 0 : 1)
    - (showStatus ? 0 : 1)
    - (showLawyer ? 0 : 1)
    - (showAcceptedDate ? 0 : 1)

  // ── Состояние формы документа ─────────────────────────────────────────────
  const isDsForm = formData.record_type !== DOC_TYPE.CONTRACT
  const formParentDoc = formData.parent_contract_id ? docIndex.byId.get(formData.parent_contract_id) : null
  // Тендер, который ДС получит от договора, если своего не выбрать.
  const formParentTender = isDsForm && formParentDoc ? docTender(formParentDoc, docIndex.byId) : null
  // Условия завершённого документа заморожены (то же правило в триггере БД):
  // иначе актуальные суммы поменялись бы задним числом и без следа в истории.
  const formFrozen = !!editingContract && isCompleted(editingContract)
  // Номер договора по схеме объекта (КОД-ДП-ГГ-NNN): следующий по счётчику; null — ДС, нет кода у объекта или нумерации,
  // не указан вид. Вид договора (20270431) задаёт метку номера и счётчик.
  const formObject = formData.object_id ? objects.find(o => o.id === formData.object_id) : null
  const formKind = kindsEnabled ? formData.contract_kind : DEFAULT_KIND
  const needsKind = kindsEnabled && !isDsForm && !formKind
  const schemeNext = !isDsForm && numbering.supported ? nextContractNumber(formObject, numbering.counters, undefined, formKind) : null
  // Номер в поле уже по схеме этого объекта и вида — подсказка «Подставить» не нужна.
  const numberParsed = parseSchemeNumber(formData.contract_number)
  const numberScheme = numberParsed && (kindsEnabled || numberParsed.kind === DEFAULT_KIND) ? numberParsed : null
  const numberMatchesObject = !!numberScheme && numberScheme.codeKey === codeKey(formObject?.contract_code)
  const numberOtherKind = !!numberScheme && !!formKind && numberScheme.kind !== formKind
  const schemeNumber = schemeNext?.number || ''
  // Номер присваивает база (миграция 20270431). Вписать его может администратор, а у договоров, внесённых раньше, и импортированных —
  // все, кто правит реестр. «Присвоить» — у договора без номера и у договора с номером по схеме другого объекта или вида; пока вид
  // не указан, кнопка просит его выбрать.
  const numberTypable = !numberAuto || isAdmin || isSuperAdmin || (!!editingContract && !isNumberLocked(editingContract))
  const numberOtherObject = !!numberScheme && !numberMatchesObject
  const numberCanAssign = numberAuto && !!editingContract && !isDsForm && !formFrozen
    && (needsKind ? !!numbering.supported && !!codeKey(formObject?.contract_code) : !!schemeNumber)
    && (!fullNumberKey(formData.contract_number) || numberOtherObject || numberOtherKind)
  const assignActive = numberCanAssign && !!schemeNumber && numberAssign
  const assignLabel = (() => {
    if (assignActive) return 'Не присваивать'
    const what = [numberOtherObject && 'объекту', numberOtherKind && 'виду'].filter(Boolean)
    if (what.length) return `Присвоить по новому ${what.join(' и ')}${schemeNumber ? `: ${schemeNumber}` : ''}`
    return schemeNumber ? `Присвоить ${schemeNumber}` : 'Присвоить'
  })()
  const toggleAssign = () => {
    if (needsKind) { setKindAsked(true); kindSelectRef.current?.focus(); return }
    setNumberAssign(on => !on)
  }
  useEffect(() => {
    if (!showModal || editingContract || isDsForm || !numbering.supported || numberManual) return
    if (formData.contract_number !== schemeNumber) setFormData(prev => ({ ...prev, contract_number: schemeNumber }))
  }, [showModal, editingContract, isDsForm, numbering.supported, numberManual, schemeNumber, formData.contract_number])
  // Набранное в поле, пока колонки номера не были проверены (поле было открыто), у того, кто номер не вписывает, не остаётся: у нового
  // договора там снова предварительный номер, у внесённого — прежний. У администратора набранное сохраняется.
  useEffect(() => {
    if (!showModal || isDsForm || numberTypable) return
    const own = editingContract ? editingContract.contract_number || '' : ''
    if (editingContract ? formData.contract_number === own : !numberManual) return
    setNumberManual(!!editingContract)
    setFormData(prev => ({ ...prev, contract_number: own }))
  }, [showModal, editingContract, isDsForm, numberTypable, numberManual, formData.contract_number])
  // Подпись под номером, когда его присваивает база.
  const numberHint = (() => {
    const typed = formData.contract_number.trim()
    if (assignActive) return { state: 'assign', text: `Номер присвоится при сохранении — следующий по счётчику ${schemeNext.year} года (код ${schemeNext.code}).` }
    if (editingContract) {
      // Завершённый заморожен: ни номер, ни вид здесь не меняются — не зовём их заполнять.
      if (formFrozen && (!typed || needsKind)) {
        const [lack, aim] = !typed && needsKind ? ['Без номера и вида договора', 'указать их']
          : !typed ? ['Без номера', 'присвоить номер'] : ['Вид договора не указан', 'указать вид']
        return { state: 'locked', text: `${lack}. Договор завершён: чтобы ${aim}, сначала верните его из «Завершено».` }
      }
      if (kindAsked && needsKind && numberCanAssign) return { state: 'need-kind', text: 'Сначала выберите вид договора — от него зависит номер.' }
      if (!numberTypable) {
        const from = { scheme: 'Номер присвоен по схеме объекта', manual: 'Номер вписал администратор', request: 'Номер из заявки на проверку' }[editingContract.number_source]
        if (fullNumberKey(editingContract.contract_number)) return { state: 'locked', text: `${from} — меняет администратор.` }
        if (needsKind && codeKey(formObject?.contract_code)) return { state: 'locked', text: 'Без номера. Чтобы присвоить его по схеме, выберите вид договора.' }
        return { state: 'locked', text: schemeNext ? 'Без номера — его можно присвоить по схеме объекта.' : 'Без номера: у объекта нет кода. Код задаёт администратор.' }
      }
      const byScheme = numberOtherKind ? 'Номер по схеме объекта, но другого вида договора.' : 'Номер по схеме объекта.'
      return { state: 'manual', text: numberMatchesObject ? byScheme : typed ? 'Свой номер — не по схеме объекта.' : 'Без номера — договор подсветится в реестре.' }
    }
    if (!formObject) return { state: 'no-object', text: `Выберите объект — номер присвоится по схеме КОД-${kindMark(formKind)}-ГГ-NNN.` }
    if (numberTypable && numberManual && fullNumberKey(typed)) {
      const byScheme = numberOtherKind ? 'Номер по схеме объекта, но другого вида договора.' : 'Номер по схеме объекта, вписан вручную.'
      return { state: 'manual', text: numberMatchesObject ? byScheme : 'Свой номер — не по схеме объекта.' }
    }
    if (!numbering.supported) return { state: 'auto', text: 'Номер присвоится при сохранении по схеме объекта.' }
    if (!schemeNext) return { state: 'no-code', text: 'У объекта нет кода — договор сохранится без номера. Код задаёт администратор: «Документы» → «Нумерация договоров».' }
    // «б/н», «без номера», прочерк — для базы пустой номер: она выдаст свой.
    if (numberManual && typed && !fullNumberKey(typed)) return { state: 'auto', text: `Это не номер — при сохранении присвоится по счётчику ${schemeNext.year} года (код ${schemeNext.code}): ${schemeNumber}.` }
    return { state: 'auto', text: `Предварительный номер: присвоится при сохранении по счётчику ${schemeNext.year} года (код ${schemeNext.code}).${numberTypable ? ' Можно вписать свой.' : ''}` }
  })()
  const handleNumberInput = (e) => {
    setNumberManual(true)
    setNumberAssign(false)
    handleInputChange(e)
  }
  const applySchemeNumber = () => {
    if (!schemeNumber) return
    setNumberManual(false)
    setFormData(prev => ({ ...prev, contract_number: schemeNumber }))
  }
  const changedFieldsNow = useMemo(
    () => (isDsForm && amendmentInherited ? collectChangedFields(amendmentInherited, formData) : []),
    [isDsForm, amendmentInherited, formData])
  const changedSet = useMemo(() => new Set(changedFieldsNow), [changedFieldsNow])
  // Поле, которое ДС переопределяет, подсвечиваем — видно, что именно уходит в
  // changed_fields.
  const fieldGroupCls = (field, extra = '') =>
    `form-group${extra ? ` ${extra}` : ''}${changedSet.has(field) ? ' is-ds-changed' : ''}`

  // Изменяемый документ выбирают в форме нового ДС (24.12.2026): «Добавить договор» → тип ДС открывает её без документа.
  const canPickParent = showModal && isDsForm && !editingContract
  const parentOptions = useMemo(
    () => (canPickParent
      ? amendmentTargets({
        docs: contracts,
        index: docIndex,
        type: formData.record_type,
        plan: (doc) => planAmendment(formData.record_type, doc, docIndex),
        objectId: formData.object_id,
        partyNames: (doc) => contractParties(doc).map(p => p.name),
      })
      : []),
    [canPickParent, contracts, docIndex, formData.record_type, formData.object_id])
  const handleParentPick = (id) => {
    const target = docIndex.byId.get(id)
    if (!target) return
    handleAddAmendment(target, formData.record_type, { contract_number: formData.contract_number, contract_date: formData.contract_date })
  }

  // Смена типа в форме нового документа: родитель и наследование зависят от типа.
  const handleTypeChange = (e) => {
    const type = e.target.value
    if (type === DOC_TYPE.CONTRACT) {
      setAmendmentTarget(null)
      setAmendmentInherited(null)
      setFormData(prev => ({ ...prev, record_type: type, parent_contract_id: '' }))
      return
    }
    const target = amendmentTarget || formParentDoc
    if (!target) {
      // Номер, подставленный по схеме договоров, ДС не нужен; вернут тип «Договор» — форма подставит его снова.
      const autoNumber = numbering.supported && !numberManual
      setFormData(prev => ({ ...prev, record_type: type, ...(autoNumber && !isDsForm ? { contract_number: '' } : {}) }))
      return
    }
    handleAddAmendment(target, type)
  }

  // ── Раскрытый договор: список его ДС (29.10.2026, с 18.12.2026 — только список) ─────────────────
  // ДС не вываливаются под договором полными строками таблицы: под строкой договора — список ДС, по строке на ДС. Работа юриста
  // (статус, юрист, сроки, примечание, приложения), пути и «ПС», сведения и ID — в карточке договора и ДС (/contracts/:id).

  // Статус документа — выпадающий список с короткой подписью (полное название — в списке и подсказке).
  const renderStatusPicker = (doc) => (
    <FilterDropdown
      className="status-fdrop"
      label=""
      value={doc.status || 'new_request'}
      onChange={(v) => handleStatusChange(doc.id, v)}
      options={STATUS_OPTIONS}
      disabled={!canEditContracts}
      formatTrigger={(lbl) => {
        const opt = STATUS_OPTIONS.find(o => o.label === lbl)
        return (
          <span className={`status-badge ${opt?.className || ''}`} title={lbl}>
            {opt?.short || lbl}
          </span>
        )
      }}
      renderOption={(o) => <span className={`status-badge ${o.className || ''}`}>{o.label}</span>}
    />
  )

  // ДС в списке раскрытого договора — одна строка без своего раскрытия (18.12.2026, владелец): номер, дата, тип, «к ДС №…», статус,
  // «просрочено», предмет (многоточием) и сумма — собственная сумма документа, а не итог ветки; справа «Открыть» (карточка ДС) и
  // действия значками, как у строки договора. Работа юриста, пути, «ПС», приложения и ID ДС — в карточке ДС. q — строка поиска: ДС,
  // которое нашёл поиск, и ДС из «Открыть в реестре» (?id=, focusDoc.dsId) подсвечено.
  const renderDsItem = (ds, q) => {
    const dsDeleted = !!ds.deleted_at
    const overdue = !dsDeleted && isContractOverdue(ds, todayStr)
    const date = formatDateRu(ds.contract_date)
    const parentDoc = ds.parent_contract_id ? docIndex.byId.get(ds.parent_contract_id) : null
    const opt = statusOption(ds.status || 'new_request')
    const amount = formatMoney(effectiveDocumentAmount(ds), ds.currency)
    const hit = focusDoc?.dsId === ds.id || (!!q && [ds.contract_number, ds.display_id != null ? String(ds.display_id) : '', docIdSearchText(ds, idIndex, q), ds.work_name]
      .filter(Boolean).join(' ').toLowerCase().includes(q))
    const numLabel = ds.contract_number ? `№ ${ds.contract_number}` : ''
    return (
      <li key={ds.id} data-ds-row={ds.id} className={`ce2-ds${hit ? ' is-hit' : ''}${dsDeleted ? ' is-deleted' : ''}`}>
        <div className="ce2-ds-head">
          <div className="ce2-ds-line">
            <span className="ce2-ds-num">
              {numLabel || <span className="cds-missing">№ не присвоен</span>}
            </span>
            <span className="ce2-ds-date">{date ? `от ${date}` : 'дата не указана'}</span>
            <span className={`ds-type-badge is-${ds.record_type}`} title={DOC_TYPE_LABEL[ds.record_type]}>
              {DOC_TYPE_SHORT[ds.record_type]}
            </span>
            {/* ДС, которое меняет другое ДС, а не сам договор. */}
            {parentDoc && isAmendment(parentDoc) && (
              // ID в таблице не показываем (он в карточке): у изменяемого ДС без номера — дата, нет и её — «без номера»; ID — только в подсказке.
              <span className="ds-parent-note" title={`Изменяемый документ${parentDoc.display_id != null ? ` (ID ${docIdLabel(parentDoc, idIndex)})` : ''}`}>
                к ДС {parentDoc.contract_number ? `№ ${parentDoc.contract_number}` : formatDateRu(parentDoc.contract_date) ? `от ${formatDateRu(parentDoc.contract_date)}` : 'без номера'}
              </span>
            )}
            {dsDeleted
              ? <span className="status-badge status-deleted">Удалён</span>
              : <span className={`status-badge ${opt?.className || ''}`} title={opt?.label}>{opt?.short || opt?.label}</span>}
            {overdue && <span className="ce2-ds-overdue" title="Просрочена плановая дата подписания">просрочено</span>}
            <span className="ce2-ds-work" title={ds.work_name || ''}>{ds.work_name || 'предмет не указан'}</span>
            <span className="ce2-ds-amount">{amount || '—'}</span>
          </div>
          <Link
            to={`/contracts/${ds.id}`}
            state={FROM_REGISTRY}
            className="ce2-ds-open"
            aria-label={`Открыть карточку ДС${numLabel ? ` ${numLabel}` : ''}`}
            title="Открыть карточку ДС — колёсиком мыши в новой вкладке"
          >Открыть</Link>
          <div className="ce2-ds-actions">
            {dsDeleted ? (
              <>
                {canEditContracts && (
                  <button
                    type="button"
                    className="btn-icon btn-restore"
                    onClick={() => handleRestoreContract(ds.id, ds.contract_number)}
                    title="Восстановить"
                    aria-label="Восстановить"
                  ><RestoreIcon /></button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    className="btn-icon btn-delete"
                    onClick={() => handleHardDeleteContract(ds.id, ds.contract_number)}
                    title="Удалить безвозвратно (админ)"
                    aria-label="Удалить безвозвратно"
                  ><TrashIcon /></button>
                )}
              </>
            ) : canEditContracts ? (
              <>
                <button
                  type="button"
                  className="btn-icon btn-add-ds"
                  onClick={() => handleAddAmendment(ds)}
                  title="Создать ДС к этому соглашению"
                  aria-label="Создать ДС к этому соглашению"
                ><AddDocIcon /></button>
                <button
                  type="button"
                  className="btn-icon btn-edit"
                  onClick={() => handleEditContract(ds)}
                  title="Редактировать ДС"
                  aria-label="Редактировать ДС"
                ><EditIcon /></button>
                <button
                  type="button"
                  className="btn-icon btn-delete"
                  onClick={() => handleSoftDeleteContract(ds.id, ds.contract_number)}
                  title="Удалить ДС"
                  aria-label="Удалить ДС"
                ><TrashIcon /></button>
              </>
            ) : null}
          </div>
        </div>
      </li>
    )
  }

  // Строка под раскрытым договором: только список его ДС (область ce2-area-ds). Раньше здесь были ещё работа юриста, приложения и
  // сведения договора — с 18.12.2026 они в карточке договора. Вызывается только у договора с ДС (hasDs).
  const renderExpandedRow = (contract) => {
    const dsList = nestedDsOf(contract.id)
    // Выбран статус — ДС только этого статуса: говорим, сколько их у договора ещё.
    const totalDs = flattenTree(contract, docIndex).length
    const q = searchText.trim().toLowerCase()
    return (
      <tr className="contract-expanded-row" onClick={(e) => e.stopPropagation()}>
        <td colSpan={tableColCount}>
          {/* ce2-wrap — контейнер для @container: раскладка строк ДС — по ширине таблицы, а не окна (слева меню, у браузера свой
              масштаб). */}
          <div className="ce2-wrap">
            <section className="ce2-area ce2-area-ds" aria-label="Дополнительные соглашения">
              <div className="ce2-area-head">
                <span className="ce2-area-title">Дополнительные соглашения</span>
                <span className="ce2-area-count">{dsList.length}</span>
                {totalDs > dsList.length && (
                  <span className="ce2-area-sub" title="Остальные ДС договора — в других статусах: без выбранного статуса видны все">
                    ещё {totalDs - dsList.length} в других статусах
                  </span>
                )}
              </div>
              <ul className="ce2-ds-list">
                {dsList.map(ds => renderDsItem(ds, q))}
              </ul>
            </section>
          </div>
        </td>
      </tr>
    )
  }

  return (
    // ui-work — общий рабочий стиль разделов (src/styles/workUi.css): шапка, вкладки и панель как у
    // «Тендеров» и «Заявки на ДС». cr-dense — плотный вариант реестра (конец ContractRegistryPolish.css);
    // на телефоне договоры идут карточками, их вид не меняем.
    <div className={`contract-registry contracts-page-v2 ui-work${isPhone ? '' : ' cr-dense'}`}>
      {/* Шапка — одна строка, как в других разделах: название с плиткой и охват реестра слева
          (то, что показано ниже), действия раздела справа. */}
      <div className="registry-header">
        <h2>
          <IconTile tone="sand" className="page-icon-tile"><IconContracts /></IconTile>
          Реестр по договорам
        </h2>
        {/* Отдел: сначала выбираем, какой реестр смотрим, и только потом — статус внутри него (ниже). Один список
            (24.11.2026): нажатие раскрывает выбор; по умолчанию «ОС и ГО». Чисел здесь нет — они на кнопках статуса. */}
        <FilterDropdown
          label=""
          value={dept}
          onChange={(v) => changeDept(v || 'all')}
          options={DEPTS.map(d => ({ value: d.key, label: d.label }))}
          allLabel="ОС и ГО"
          triggerTitle={`Отдел: ${DEPTS.find(d => d.key === dept)?.hint || ''}`}
          className="registry-dept"
        />
        <div className="cr-header-actions">
          {/* Путь к общей папке раздела — в окне «Документы» (24.11.2026, решение пользователя); путь к папке конкретного
              договора — в его строке реестра. Структура хранения, приложения, импорт Excel, загрузка ПСДЦ и шаблоны — в окне «Документы»,
              как у «Тендеров — Основное строительство». */}
          <button
            type="button"
            onClick={() => setShowDocsMenu(true)}
            className="btn-view-toggle contracts-docs-btn"
            title="Шаблоны (понятийное соглашение, ДП), структура хранения, приложения, импорт Excel и загрузка ПСДЦ"
          >
            <IconDocsStack size={15} />
            <span>Документы</span>
          </button>
          {/* «Компактный вид» — переключатель (18.12.2026, владелец): включён — нет столбцов «Статус», «Юрист» и «Принят в
              работу» (они в карточке договора; столбца «План. подписания» нет с 10.12.2026). По умолчанию включён. На телефоне
              таблицы нет — переключать нечего. */}
          {!isPhone && (
            <button
              type="button"
              role="switch"
              aria-checked={compact}
              onClick={() => changeCompact(!compact)}
              className={`btn-view-toggle cr-switch${compact ? ' active' : ''}`}
              title={compact
                ? 'Показать столбцы «Статус», «Юрист» и «Принят в работу»'
                : 'Скрыть столбцы «Статус», «Юрист» и «Принят в работу»: больше места договору, контрагенту и работам'}
            >
              <span className="cr-switch-track" aria-hidden="true" />
              <span>Компактный вид</span>
            </button>
          )}
          {/* «+ Заявка на заключение ДП» (10.11.2026, решение пользователя: подавать — из реестра договоров) — с 11.11.2026 среди
              действий шапки; с 19.11.2026 заявка встаёт на доску проверки ДП/ДС, кнопка — у права doc_check_requests_create. */}
          <DpRequestCreateButton />
          {!isDeletedTab && canEditContracts && (
            <button type="button" className="btn-primary" onClick={handleAddNew}>
              + Добавить договор
            </button>
          )}
        </div>
      </div>

      {/* Статус — переключателями: ничего не выбрано — все статусы, кроме удалённых; повторное нажатие на выбранный снимает
          его. Число на кнопке — договоры и ДС вместе. «Удаленные» — справа, красным. Вкладок вида документа нет (18.12.2026). */}
      <div className="status-tabs cr-tabs">
        <div className="cr-status-chips" role="group" aria-label="Статус">
          {STATUS_CHIPS.map(tab => {
            const on = activeTab === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                aria-pressed={on}
                data-tab={tab.key}
                className={`cr-status-chip${on ? ' active' : ''}${tab.key === 'deleted' ? ' tab-deleted' : ''}`}
                title={on ? 'Снять отбор: все статусы' : tab.hint}
                onClick={() => setActiveTab(on ? 'all' : tab.key)}
              >
                {tab.label}
                <span className="cr-status-count">{tabCounts[tab.key]}</span>
                {on && <span className="cr-status-x" aria-hidden="true">×</span>}
              </button>
            )
          })}
        </div>
      </div>

      {/* Панель: что показывать и поиск с фильтрами — одной строкой, как у «Заявки на ДС»;
          при нехватке места переносится, элементы не сжимаются. */}
      <div className="cr-toolbar">
        <div className="ui-search">
          <IconSearch />
          {/* Короткая подсказка помещается целиком; где ищет поле — в aria-label. */}
          <input
            type="search"
            className="cr-search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="№, контрагент, работы, ID"
            aria-label="Поиск по ID, номеру договора или ДС, контрагенту и работам"
          />
        </div>
        <FilterDropdown
          label=""
          multiple
          value={filterObjectIds}
          onChange={setFilterObjectIds}
          options={objectFilterOptions.map(o => ({ value: o.id, label: o.name, status: o.status }))}
          searchable
          searchPlaceholder="Поиск объекта…"
          allLabel="Все объекты"
          icon={<IconObject size={15} />}
          renderOption={(o) => (
            <span className="obj-option">
              <span className="obj-option-name">{o.label}</span>
              <ObjectDeptBadge status={o.status} />
            </span>
          )}
        />
        <FilterDropdown
          label=""
          multiple
          value={filterCounterpartyIds}
          onChange={setFilterCounterpartyIds}
          options={counterpartyOptions}
          searchable
          searchPlaceholder="Название или ИНН…"
          matchOption={matchCounterpartyOption}
          allLabel="Все контрагенты"
          icon={<IconJoint size={15} />}
        />
        {/* На компьютере фильтр — в заголовке «Работы», где под работами плашка подразделения
            (как у тендеров); на телефоне шапки таблицы нет, поэтому он здесь. */}
        {divisionEnabled && isPhone && (
          <VorDivisionFilter subject="contract" value={filterDivisions} onChange={setFilterDivisions} counts={divisionCounts} />
        )}
        <FilterDropdown
          label=""
          value={filterLawyerId}
          onChange={setFilterLawyerId}
          options={lawyerDropdownOptions}
          searchable
          searchPlaceholder="Поиск юриста…"
          allLabel="Все юристы"
          icon={<IconUser size={15} />}
        />
        {focusDoc && (
          <button
            type="button"
            className="cr-focus-chip"
            onClick={() => setFocusDoc(null)}
            title="Показан документ из заявки — нажмите, чтобы вернуться ко всему реестру"
          >
            {focusDoc.label}<span className="cr-status-x" aria-hidden="true">×</span>
          </button>
        )}
        {hasActiveFilters && (
          <button
            type="button"
            className="cr-filter-clear"
            onClick={resetFilters}
            title="Сбросить поиск и фильтры"
          >Сбросить</button>
        )}
      </div>

      {signalNotice && (
        <div ref={signalNoticeRef} className={`srd-notice is-${signalNotice.kind}`} role="status" aria-live="polite" tabIndex={-1}>
          <div className="srd-notice-text">
            <strong>{signalNotice.headline}</strong>
            <span>{signalNotice.text}</span>
          </div>
          <div className="srd-notice-actions">
            {signalNotice.info ? (
              <button type="button" className="srd-btn" onClick={() => setSignalNotice(null)}>Понятно</button>
            ) : (
              <>
                <button type="button" className="srd-btn is-primary" onClick={(e) => setSignalDialog({ contractId: signalNotice.contractId, opener: e.currentTarget })}>Сверить</button>
                <button type="button" className="srd-btn" onClick={() => setSignalNotice(null)}>Позже</button>
              </>
            )}
          </div>
        </div>
      )}

      {!loading && totalCount > 0 && renderPagination('top')}

      {loading ? (
        <LoadingState label="Загружаем записи…" />
      ) : isPhone ? (
        filteredSortedContracts.length === 0 ? (
          <div className="no-data" style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-tertiary)' }}>
            {hasActiveFilters
              ? 'Нет договоров под выбранные фильтры.'
              : isDeletedTab ? 'Нет удалённых договоров.' : 'Нет договоров.'}
          </div>
        ) : (
          <div className="mcard-list">
            {pagedContracts.map((contract) => {
              // Удалён ли сам документ, а не вкладка: на вкладке бывает договор в другом состоянии, показанный ради своих ДС.
              const docDeleted = !!contract.deleted_at
              const overdue = !docDeleted && isContractOverdue(contract, todayStr)
              const dsNum = contract.contract_number
              const dsDate = formatDateRu(contract.contract_date)
              const opt = statusOption(contract.status || 'new_request')
              const partiesText = contractParties(contract).map(p => p.name).join(', ') || '—'
              const lawyerName = contractLawyerName(contract, employees) || '—'
              const shown = liveChildren(contract, docIndex).length > 0 ? currentTerms(contract, docIndex).view : contract
              const workName = shown.work_name || contract.tenders?.work_description || ''
              return (
                <Link
                  key={contract.id}
                  to={`/contracts/${contract.id}`}
                  state={FROM_REGISTRY}
                  data-doc-row={contract.id}
                  className={`mcard is-tappable${overdue ? ' mcard-overdue' : ''}`}
                >
                  <div className="mcard-head">
                    <span className="mcard-num">
                      {dsNum ? `№ ${dsNum}` : '№ не присвоен'}
                    </span>
                    {docDeleted
                      ? <span className="status-badge status-deleted">Удалён</span>
                      : <span className={`status-badge ${opt?.className || ''}`}>{opt?.label || '—'}</span>}
                  </div>
                  <div className="mcard-title">
                    {contract.objects?.name || '—'}
                    {isWarrantyObject(contract.objects?.status) && <ObjectDeptBadge status={contract.objects?.status} />}
                  </div>
                  {workName && <div className="mcard-desc">{workName}</div>}
                  <div className="mcard-rows">
                    {docTender(contract, docIndex.byId) && (
                      <div className="mcard-row">
                        <span className="mcard-label">Тендер</span>
                        <span className="mcard-value">{tenderTitle(docTender(contract, docIndex.byId))}</span>
                      </div>
                    )}
                    {divisionEnabled && VOR_DIVISION_LABEL[divisionOf(contract)] && (
                      <div className="mcard-row">
                        <span className="mcard-label">Подразделение</span>
                        <span className="mcard-value">{VOR_DIVISION_LABEL[divisionOf(contract)]}</span>
                      </div>
                    )}
                    <div className="mcard-row">
                      <span className="mcard-label">Контрагент</span>
                      <span className="mcard-value">{partiesText}</span>
                    </div>
                    {/* Сумма — одним числом: действующая сумма ДП (с учётом завершённых ДС), как в таблице. ДГП, % ГП и
                        ПСДЦ — в карточке договора. */}
                    <div className="mcard-row">
                      <span className="mcard-label">Сумма</span>
                      <span className="mcard-value">{formatMoney(amountById.get(contract.id), shown.currency) || '—'}</span>
                    </div>
                    <div className="mcard-row">
                      <span className="mcard-label">Юрист</span>
                      <span className="mcard-value">{lawyerName}</span>
                    </div>
                    <div className="mcard-row">
                      <span className="mcard-label">План. подписания</span>
                      <span className={`mcard-value${overdue ? ' is-overdue' : ''}`}>
                        {formatDateRu(contract.signed_date) || '—'}{overdue ? ' · просрочено' : ''}
                      </span>
                    </div>
                  </div>
                  <div className="mcard-foot">
                    <span className="mcard-chip">{dsDate ? `от ${dsDate}` : 'дата не указана'}</span>
                    {/* ДС на телефоне — в карточке договора, здесь только их число. */}
                    {hasDs(contract.id) && (
                      <span className="mcard-chip">
                        ДС: {nestedDsOf(contract.id).length}{tabView.context.has(contract.id) ? ' · показан ради ДС' : ''}
                      </span>
                    )}
                    <span className="mcard-open">Открыть ›</span>
                  </div>
                </Link>
              )
            })}
          </div>
        )
      ) : (
      <div className="table-container" ref={tableAreaRef}>
        <table className={`contracts-table contracts-table-compact${narrowView ? ' is-narrow' : ''}${compact ? ' is-compact' : ''}`}>
          <colgroup>
            {showRowNumber && <col className="cg-num" />}
            <col className="cg-object" />
            <col className="cg-ds" />
            <col className="cg-counterparty" />
            <col className="cg-work" />
            <col className="cg-amount" />
            {showStatus && <col className="cg-status" />}
            {showLawyer && <col className="cg-lawyer" />}
            {showAcceptedDate && <col className="cg-accepted" />}
            <col className="cg-actions" />
          </colgroup>
          <thead>
            <tr>
              {showRowNumber && <th className="th-num">№</th>}
              {sortableTh('object', 'Объект')}
              {sortableTh('number', 'Договор / № ДС')}
              {sortableTh('counterparty', 'Контрагент')}
              <th className={divisionFilterOn ? 'th-filtered' : undefined}>
                {divisionEnabled ? (
                  <span className="cth-work">
                    <span>Работы</span>
                    <VorDivisionFilter subject="contract" inHeader value={filterDivisions} onChange={setFilterDivisions} counts={divisionCounts} />
                  </span>
                ) : 'Работы'}
              </th>
              {sortableTh('amount', 'Сумма')}
              {showStatus && sortableTh('status', 'Статус')}
              {showLawyer && <th title="Ответственный юрист">Юрист</th>}
              {showAcceptedDate && sortableTh('accepted', <>Принят<br />в работу</>)}
              <th className="actions-column" title="Действия"> </th>
            </tr>
          </thead>
          <tbody>
            {filteredSortedContracts.length === 0 ? (
              <tr>
                <td colSpan={tableColCount} className="no-data">
                  {hasActiveFilters
                    ? 'Нет договоров под выбранные фильтры.'
                    : isDeletedTab
                      ? 'Нет удалённых договоров.'
                      : activeTab === 'all'
                        ? 'Договоров пока нет.'
                        : `Нет договоров со статусом «${STATUS_LABEL[activeTab] || activeTab}».`}
                </td>
              </tr>
            ) : (
              pagedContracts.map((contract, index) => {
                // Раскрывается только договор с ДС (hasDs): у остальных ни стрелки, ни щелчка по строке.
                const dsCount = nestedDsOf(contract.id).length
                const canExpand = dsCount > 0
                const isExpanded = canExpand && isRowOpen(contract.id)
                const toggleExpand = () => toggleRow(contract.id)
                // Удалён ли сам документ, а не вкладка: на вкладке бывает договор в другом состоянии, показанный ради своих ДС.
                const docDeleted = !!contract.deleted_at
                const dsNum = contract.contract_number
                const dsDate = formatDateRu(contract.contract_date)
                // Договор можно завести без номера/даты — подсвечиваем такие в реестре.
                const missingLabel = [!dsNum && 'номер', !dsDate && 'дата договора'].filter(Boolean).join(', ')
                const parties = contractParties(contract)
                // Условия с учётом завершённых ДС на изменение ВОР; сумма — одним числом (amountById).
                const shown = liveChildren(contract, docIndex).length > 0 ? currentTerms(contract, docIndex).view : contract
                const rowDivision = divisionEnabled ? divisionOf(contract) : null
                const rowTender = docTender(contract, docIndex.byId)
                // «Показан ради ДС»: договор в другом статусе, показанный из-за своих ДС. В столбце «Статус», а при скрытом
                // «Статусе» (компактный вид) — под номером договора.
                const ctxNote = tabView.context.has(contract.id) && (
                  <span className="ctx-ds-note" title="Договор в другом статусе: он на вкладке, потому что здесь его ДС">показан ради ДС</span>
                )
                return (
                <Fragment key={contract.id}>
                <tr
                  data-doc-row={contract.id}
                  // is-alt — каждый второй договор подложкой: так договоры отделяются друг от друга
                  // (раскрытая область под строкой не сбивает чередование — считается по договорам).
                  className={`contract-row ${docDeleted ? 'row-deleted' : ''} ${isExpanded ? 'is-expanded' : ''}${canExpand ? ' is-expandable' : ''}${index % 2 ? ' is-alt' : ''}`}
                  onClick={canExpand ? toggleExpand : undefined}
                  title={canExpand ? 'Нажмите, чтобы показать дополнительные соглашения к договору' : undefined}
                >
                  {showRowNumber && (
                    <td className="cell-num">
                      <span className={`expand-chev ${isExpanded ? 'open' : ''}${canExpand ? '' : ' is-none'}`} aria-hidden>▸</span>
                      <span className="cell-num-value">{pageStart + index + 1}</span>
                    </td>
                  )}
                  <td className="cell-object">
                    {/* Стрелка раскрытия переезжает сюда, когда колонки «№» нет. */}
                    {!showRowNumber && (
                      <span className={`expand-chev ${isExpanded ? 'open' : ''}${canExpand ? '' : ' is-none'}`} aria-hidden>▸</span>
                    )}
                    {contract.objects?.name || '—'}
                    {/* Бейдж только у ГО: объектов ОС большинство, метка на каждом — визуальный шум. */}
                    {isWarrantyObject(contract.objects?.status) && <ObjectDeptBadge status={contract.objects?.status} />}
                  </td>
                  {/* Красной полосы у ячейки нет: 13.11.2026 её убрали у договоров без даты, 24.11.2026 — совсем (у договора
                      без номера дата обычно тоже пустая, и полоса снова была «у договоров без даты»). Незаполненное видно
                      надписями «№ не присвоен» и «дата не указана». */}
                  <td
                    className="cell-contract-num"
                    onClick={(e) => e.stopPropagation()}
                    title={missingLabel ? `Не заполнено: ${missingLabel}` : undefined}
                  >
                    {/* Номер (ссылка на карточку) и дата; справа — тип ДС и «ДС: N» (раскрывает список ДС). Щелчок по ячейке строку не
                        раскрывает. ID, пути значками и «ПС» ушли в карточку договора (18.12.2026). */}
                    <div className="cnum-head">
                      <Link
                        to={`/contracts/${contract.id}`}
                        state={FROM_REGISTRY}
                        className={`contract-ds-link ${isExpanded ? 'is-active' : ''}`}
                        onClick={(e) => e.stopPropagation()}
                        title="Открыть карточку договора (колёсиком мыши — в новой вкладке)"
                      >
                        {dsNum
                          ? <span className="cds-main">№ {dsNum}</span>
                          : <span className="cds-main cds-missing">№ не присвоен</span>}
                        {dsDate
                          ? <span className="cds-sub">от {dsDate}</span>
                          : <span className="cds-sub cds-missing">дата не указана</span>}
                      </Link>
                      {(!docDeleted || isAmendment(contract) || dsCount > 0) && (
                        <span className="cnum-side">
                          {isAmendment(contract) && (
                            <span className={`ds-type-badge is-${contract.record_type}`} title={DOC_TYPE_LABEL[contract.record_type]}>
                              {DOC_TYPE_SHORT[contract.record_type]}
                            </span>
                          )}
                          {dsCount > 0 && (
                            <button
                              type="button"
                              className={`ds-count-badge ds-toggle${isExpanded ? ' is-open' : ''}`}
                              onClick={toggleExpand}
                              aria-expanded={isExpanded}
                              title={isExpanded
                                ? 'Свернуть список дополнительных соглашений'
                                : 'Показать дополнительные соглашения под строкой'}
                            >
                              <span className="ds-toggle-chev" aria-hidden>▸</span>
                              ДС: {dsCount}
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                    {!showStatus && ctxNote}
                  </td>
                  {/* Контрагент — только имена: значки документов СБ и ДО, сводка и ИНН — в окне контрагента (подсказка с ИНН
                      и пометкой основной стороны остаётся). Каждое имя — кнопка: открывает окно контрагента; щелчок строку не
                      раскрывает. */}
                  <td className="cell-counterparty">
                    {parties.length === 0 ? '—' : (
                      <ul className="cp-list">
                        {parties.map((p, i) => (
                          <li key={p.id} title={[parties.length > 1 && i === 0 && 'Основная сторона', p.inn && `ИНН ${p.inn}`].filter(Boolean).join(' · ') || undefined}>
                            <button
                              type="button"
                              className="cp-name-btn"
                              data-cp-open={`${contract.id}:${p.id}`}
                              aria-haspopup="dialog"
                              onClick={(e) => { e.stopPropagation(); setCpWindow({ party: p, rowId: contract.id }) }}
                            >{p.name}</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="cell-work" title={shown.work_name || contract.tenders?.work_description || ''}>
                    <span className="work-text">{shown.work_name || contract.tenders?.work_description || '—'}</span>
                    {rowTender && (
                      <Link
                        className="ctender"
                        to={`/tenders/${rowTender.id}`}
                        title={`${rowTender.inherited ? 'Тендер договора' : 'Тендер'}: ${rowTender.description || 'описания нет'}`}
                        onClick={(e) => e.stopPropagation()}
                      >{tenderTitle(rowTender)}</Link>
                    )}
                    {/* Подразделение — как у тендеров: плашка под работами. Правится у договора; у ДС —
                        подразделение договора, только показ. Щелчок по плашке строку не раскрывает. */}
                    {divisionEnabled && (
                      <span className="cdiv" onClick={(e) => e.stopPropagation()}>
                        <VorDivisionChip
                          subject="contract"
                          value={rowDivision}
                          canEdit={canEditContracts && !docDeleted && !isAmendment(contract)}
                          onChange={(v) => handleInlineField(contract.id, 'division', v || '')}
                        />
                      </span>
                    )}
                  </td>
                  {/* Сумма — одним числом: действующая сумма ДП (с учётом завершённых ДС, без них — сумма документа: ПСДЦ, иначе
                      ручная). Ни подписей, ни тегов, ни второй строки; ДГП, % ГП и ПСДЦ — в карточке договора. */}
                  <td className="cell-amount">
                    {formatMoney(amountById.get(contract.id), shown.currency) || '—'}
                  </td>
                  {showStatus && (
                    <td className="cell-status" onClick={(e) => e.stopPropagation()}>
                      {docDeleted ? (
                        <span className="status-badge status-deleted">Удалён</span>
                      ) : renderStatusPicker(contract)}
                      {ctxNote}
                    </td>
                  )}
                  {showLawyer && (
                  <td className="cell-lawyer" onClick={(e) => e.stopPropagation()}>
                    <FilterDropdown
                      label=""
                      value={shownLawyerId(contract, employees)}
                      onChange={(v) => handleInlineField(contract.id, LAWYER_FIELD, v)}
                      options={lawyerDropdownChoices}
                      searchable
                      searchPlaceholder="Поиск юриста…"
                      allLabel="—"
                      formatTrigger={formatPersonShortName}
                      disabled={!canEditContracts || docDeleted}
                    />
                  </td>
                  )}
                  {showAcceptedDate && (
                    <td className="cell-date" onClick={(e) => e.stopPropagation()}>
                      <InlineDateCell
                        value={contract.accepted_date}
                        onChange={(v) => handleInlineField(contract.id, 'accepted_date', v)}
                        disabled={!canEditContracts || docDeleted}
                      />
                    </td>
                  )}
                  <td className="actions-cell" onClick={(e) => e.stopPropagation()}>
                    <div className="actions-inner">
                      {docDeleted ? (
                        <>
                          {canEditContracts && (
                            <button
                              className="btn-icon btn-restore"
                              onClick={() => handleRestoreContract(contract.id, contract.contract_number)}
                              title="Восстановить"
                              aria-label="Восстановить"
                            ><RestoreIcon /></button>
                          )}
                          {isAdmin && (
                            <button
                              className="btn-icon btn-delete"
                              onClick={() => handleHardDeleteContract(contract.id, contract.contract_number)}
                              title="Удалить безвозвратно (админ)"
                              aria-label="Удалить безвозвратно"
                            ><TrashIcon /></button>
                          )}
                        </>
                      ) : canEditContracts ? (
                        <>
                          <button
                            className="btn-icon btn-add-ds"
                            onClick={() => handleAddAmendment(contract)}
                            title="Создать дополнительное соглашение к этому документу"
                            aria-label="Создать ДС"
                          ><AddDocIcon /></button>
                          <button
                            className="btn-icon btn-edit"
                            onClick={() => handleEditContract(contract)}
                            title="Редактировать"
                            aria-label="Редактировать"
                          ><EditIcon /></button>
                          <button
                            className="btn-icon btn-delete"
                            onClick={() => handleSoftDeleteContract(contract.id, contract.contract_number)}
                            title="Удалить"
                            aria-label="Удалить"
                          ><TrashIcon /></button>
                        </>
                      ) : null}
                    </div>
                  </td>
                </tr>
                {isExpanded && renderExpandedRow(contract)}
                </Fragment>
                )
              })
            )}
          </tbody>
        </table>
      </div>
      )}

      {!loading && totalCount > 0 && renderPagination('bottom')}

      {/* Модалка добавления/редактирования договора */}
      {showImportModal && canEditContracts && (
        <Suspense fallback={null}>
          <ContractsImportModal
            counterparties={counterparties}
            objects={objects}
            employees={employees}
            refsReady={formRefsReady}
            numberAuto={numberAuto}
            kinds={kindsEnabled}
            numbersBlock={numberColumnsBlock}
            onRetryNumbers={numberColumns?.failed ? checkNumberColumns : null}
            signalReview={signalCanEdit}
            onClose={() => setShowImportModal(false)}
            onImported={() => { setShowImportModal(false); fetchContracts() }}
          />
        </Suspense>
      )}

      {cpWindow && (
        <CounterpartyInfoModal
          counterpartyId={cpWindow.party.id}
          counterparty={{ id: cpWindow.party.id, name: cpWindow.party.name, inn: cpWindow.party.inn, status: cpWindow.party.status }}
          // Кнопка имени могла быть пересоздана (перерисовка таблицы) — ищем актуальную по строке и стороне.
          returnFocus={() => [...document.querySelectorAll('[data-cp-open]')].find((b) => b.dataset.cpOpen === `${cpWindow.rowId}:${cpWindow.party.id}`) || null}
          onClose={() => setCpWindow(null)}
        />
      )}

      {signalDialog && (
        <SignalReviewDialog
          contractId={signalDialog.contractId}
          contract={contracts.find(c => c.id === signalDialog.contractId) || null}
          returnFocus={() => (signalDialog.opener?.isConnected ? signalDialog.opener : (signalNoticeRef.current?.querySelector('button') || focusRegistryToolbar()))}
          onClose={() => setSignalDialog(null)}
          onChanged={handleSignalChanged}
        />
      )}

      {showModal && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>
                {editingContract
                  ? `Редактировать: ${DOC_TYPE_LABEL[formData.record_type] || 'Договор'}`
                  : isDsForm
                    ? `Создать: ${DOC_TYPE_LABEL[formData.record_type]}`
                    : 'Добавить новый договор'}
              </h3>
              <button
                className="modal-close"
                onClick={() => { setShowModal(false); setEditingContract(null); setAmendmentTarget(null); setAmendmentInherited(null) }}
              >×</button>
            </div>

            {formFrozen && (
              <div className="ds-frozen-note">
                Документ завершён: условия и идентификация заморожены. Чтобы изменить их, верните
                документ из статуса «Завершено» — или создайте ДС на изменение ВОР.
              </div>
            )}

            <form onSubmit={handleSubmit}>
              <div className="form-grid">
                <div className="form-group">
                  <label>Тип *</label>
                  <select
                    name="record_type"
                    value={formData.record_type}
                    onChange={handleTypeChange}
                    disabled={!!editingContract}
                  >
                    {RECORD_TYPE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  {editingContract ? (
                    <small className="form-hint">Тип документа не меняется. Нужен другой тип — создайте новый документ.</small>
                  ) : isDsForm ? (
                    <small className="form-hint">
                      {formData.record_type === DOC_TYPE.CHANGE
                        ? 'Изменяет условия документа своей ветки: сумма ветки заменяется, незаполненные условия наследуются.'
                        : 'Новая ветка работ к договору: её стоимость прибавляется к сумме договора после завершения.'}
                    </small>
                  ) : null}
                </div>

                {editingContract && editingContract.display_id != null && (
                  <div className="form-group">
                    <label>ID портала</label>
                    <input type="text" value={docIdLabel(editingContract, idIndex)} readOnly disabled />
                    <small className="form-hint">
                      {isDsForm
                        ? `ID договора и № ДС: меняется вместе с номером. Сквозной ID — ${editingContract.display_id}, по нему ДС тоже находится.`
                        : 'Постоянный идентификатор документа. Не изменяется.'}
                    </small>
                  </div>
                )}

                {isDsForm && (
                  <div className="form-group">
                    <label>Изменяемый документ *</label>
                    {canPickParent ? (
                      <FilterDropdown
                        className="contract-object-picker contract-parent-picker"
                        label=""
                        value={formData.parent_contract_id}
                        onChange={handleParentPick}
                        options={parentOptions}
                        searchable
                        searchPlaceholder="ID, №, контрагент, объект…"
                        filterOptions={findAmendmentTargets}
                        allLabel={formData.record_type === DOC_TYPE.EXTRA ? 'Выберите договор' : 'Выберите договор или ДС'}
                        renderOption={(o) => (
                          <span className="parent-option">
                            <span className="parent-option-main">{o.label}</span>
                            {o.about && <span className="parent-option-about">{o.about}</span>}
                            {o.note && <span className="parent-option-note">{o.note}</span>}
                          </span>
                        )}
                      />
                    ) : (
                    <input
                      type="text"
                      value={formParentDoc
                        ? `ID ${docIdLabel(formParentDoc, idIndex)} · ${formParentDoc.contract_number ? `№ ${formParentDoc.contract_number}` : 'без номера'} · ${DOC_TYPE_LABEL[formParentDoc.record_type] || 'Договор'}`
                        : 'не выбран'}
                      readOnly
                      disabled
                    />
                    )}
                    <small className="form-hint">
                      {canPickParent && !formParentDoc
                        ? 'Объект, стороны и условия подставятся из выбранного документа.'
                        : formData.record_type === DOC_TYPE.CHANGE
                        ? 'Подставлен последний документ ветки — новое изменение всегда крепится к нему.'
                        : 'ДС на дополнительные работы создаётся к основному договору.'}
                    </small>
                  </div>
                )}

                {isDsForm && amendmentInherited && (
                  <div className="form-group full-width">
                    <label>Что меняет это соглашение</label>
                    <div className="ds-changed-list">
                      {changedFieldsNow.length === 0
                        ? <span className="ds-changed-empty">Пока ничего: измените нужные поля — они подсветятся.</span>
                        : changedFieldsNow.map(f => (
                          <span key={f} className="ds-changed-chip">{OVERRIDABLE_FIELD_LABEL[f] || f}</span>
                        ))}
                    </div>
                    <small className="form-hint">
                      Остальные условия наследуются от актуального состояния ветки. Пустое поле — это не изменение.
                    </small>
                  </div>
                )}

                {/* Вид договора (20270431): задаёт метку номера (ДП, ДР, ДА, ДУ) и счётчик. У ДС своего вида нет. */}
                {kindsEnabled && !isDsForm && (
                  <div className="form-group">
                    <label htmlFor="contract-form-kind">Вид договора</label>
                    <select id="contract-form-kind" name="contract_kind" ref={kindSelectRef} value={formData.contract_kind}
                      onChange={handleInputChange} disabled={formFrozen || !canEditContracts}>
                      {/* «Не указан» бывает только у внесённых раньше и импортированных. */}
                      {editingContract && !editingContract.contract_kind && <option value="">— Не указан —</option>}
                      {CONTRACT_KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
                    </select>
                  </div>
                )}

                <div className={fieldGroupCls('contract_number')}>
                  <label htmlFor="contract-form-number">{isDsForm ? '№ ДС' : '№ договора'}</label>
                  {!isDsForm && numberAuto ? (
                    <>
                      {/* Номер присваивает база при сохранении (29.12.2026): в поле — предварительный; свой вписывает администратор. */}
                      <div className="cnum-field">
                        <input id="contract-form-number" type="text" name="contract_number" value={assignActive ? schemeNumber : formData.contract_number}
                          onChange={handleNumberInput} readOnly={!numberTypable || assignActive} className={!numberTypable || assignActive ? 'is-preview' : undefined}
                          placeholder={editingContract ? 'Без номера' : schemeNumber ? `По схеме: ${schemeNumber}` : 'Присвоится при сохранении'}
                          disabled={formFrozen} autoComplete="off" aria-describedby="contract-form-number-hint" />
                        {!editingContract && numberTypable && numberManual && schemeNumber && (
                          <button type="button" className="cnum-apply" onClick={applySchemeNumber} title={`Вернуть номер по схеме: ${schemeNumber}`}>
                            По схеме {schemeNumber}
                          </button>
                        )}
                        {numberCanAssign && (
                          <button type="button" className="cnum-apply" onClick={toggleAssign}
                            title={assignActive ? 'Оставить как было' : needsKind ? 'Сначала выберите вид договора' : `Присвоить следующий номер объекта: ${schemeNumber}`}>
                            {assignLabel}
                          </button>
                        )}
                      </div>
                      <small id="contract-form-number-hint" className="form-hint cnum-hint" data-state={numberHint.state}>{numberHint.text}</small>
                    </>
                  ) : isDsForm || !numbering.supported ? (
                    <>
                      <input id="contract-form-number" type="text" name="contract_number" value={formData.contract_number} onChange={handleInputChange} placeholder="Можно оставить пустым" disabled={formFrozen} />
                      <small className="form-hint">
                        {isDsForm
                          ? 'Номер ДС уникален внутри одного договора.'
                          : 'Если номера ещё нет — оставьте поле пустым, договор подсветится в реестре.'}
                      </small>
                    </>
                  ) : (
                    <>
                      {/* Нумерация по объектам (10.11.2026): номер по схеме подставляется, его можно заменить своим. */}
                      <div className="cnum-field">
                        <input id="contract-form-number" type="text" name="contract_number" value={formData.contract_number}
                          onChange={handleNumberInput} placeholder={schemeNumber ? `По схеме: ${schemeNumber}` : 'Номер договора'}
                          disabled={formFrozen} autoComplete="off" />
                        {schemeNumber && !formFrozen && formData.contract_number !== schemeNumber
                          && !(editingContract && numberMatchesObject) && (
                          <button type="button" className="cnum-apply" onClick={applySchemeNumber}
                            title={`Подставить следующий номер объекта: ${schemeNumber}`}>
                            Подставить {schemeNumber}
                          </button>
                        )}
                      </div>
                      <small className="form-hint cnum-hint" data-state={!formObject ? 'no-object' : !schemeNext ? 'no-code'
                        : formData.contract_number === schemeNumber && !numberManual ? 'auto' : 'manual'}>
                        {!formObject
                          ? 'Выберите объект — номер подставится по схеме КОД-ДП-ГГ-NNN. Можно ввести свой.'
                          : !schemeNext
                            ? <>У объекта нет кода для номера по схеме — введите номер вручную или оставьте пустым. Коды — «Документы» → «Нумерация договоров».</>
                            : formData.contract_number === schemeNumber && !numberManual
                              ? `Следующий номер объекта по счётчику ${schemeNext.year} года (код ${schemeNext.code}). Можно заменить своим.`
                              : numberMatchesObject
                                ? 'Номер по схеме объекта.'
                                : formData.contract_number
                                  ? 'Свой номер — не по схеме объекта.'
                                  : 'Без номера — договор подсветится в реестре.'}
                      </small>
                    </>
                  )}
                </div>

                <div className="form-group">
                  <label>{isDsForm ? 'Дата ДС' : 'Дата договора'}</label>
                  <input type="date" name="contract_date" value={formData.contract_date} onChange={handleInputChange} disabled={formFrozen} />
                </div>

                <div className="form-group full-width">
                  <label>Контрагенты (стороны договора) *</label>
                  {selectedParties.length > 0 && (
                    <div className="cp-chips">
                      {selectedParties.map((cp, i) => (
                        <span key={cp.id} className="cp-chip">
                          {i === 0 && <span className="cp-chip-badge">Основной</span>}
                          <span className="cp-chip-name">{cpLabel(cp)}</span>
                          <button
                            type="button"
                            className="cp-chip-remove"
                            title="Убрать контрагента"
                            onClick={() => handleRemoveCounterparty(cp.id)}
                          >×</button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="cp-search-wrap">
                    <input
                      type="text"
                      className="cp-search-input"
                      placeholder={formCounterpartyIds.length === 0
                        ? 'Начните вводить название или ИНН...'
                        : 'Добавить ещё контрагента (для трёхстороннего договора)...'}
                      value={counterpartySearch}
                      onChange={(e) => { setCounterpartySearch(e.target.value); setCounterpartyDropdownOpen(true) }}
                      onFocus={() => setCounterpartyDropdownOpen(true)}
                      onBlur={() => setTimeout(() => setCounterpartyDropdownOpen(false), 150)}
                      required={formCounterpartyIds.length === 0}
                    />
                    {counterpartyDropdownOpen && (
                      <div className="cp-search-dropdown">
                        {/* Список грузится в фоне: если форму открыли раньше, чем он
                            пришёл, честно говорим об этом вместо «ничего не найдено». */}
                        {!formRefsReady && counterparties.length === 0 ? (
                          <div className="cp-search-empty">Загрузка списка контрагентов…</div>
                        ) : filteredCounterparties.length === 0 ? (
                          <div className="cp-search-empty">Ничего не найдено</div>
                        ) : (
                          filteredCounterparties.slice(0, 50).map(cp => {
                            const picked = formCounterpartyIds.includes(cp.id)
                            return (
                              <button
                                type="button"
                                key={cp.id}
                                className={`cp-search-item ${picked ? 'active' : ''}`}
                                onMouseDown={() => handleSelectCounterparty(cp.id)}
                              >
                                <div className="cp-search-name">{cp.name}{picked && <span className="cp-search-picked"> ✓ выбран</span>}</div>
                                {cp.inn && <div className="cp-search-inn">ИНН: {cp.inn}</div>}
                              </button>
                            )
                          })
                        )}
                      </div>
                    )}
                  </div>
                  <small className="form-hint">Первый в списке — основной контрагент. Для трёхстороннего договора добавьте остальные стороны.</small>
                </div>

                <div className="form-group full-width">
                  <label>Объект работ *</label>
                  <FilterDropdown
                    className="contract-object-picker"
                    label=""
                    value={formData.object_id}
                    onChange={(v) => setFormData(prev => ({ ...prev, object_id: v }))}
                    options={objects.map(o => ({ value: o.id, label: o.name, status: o.status }))}
                    searchable
                    searchPlaceholder="Поиск объекта…"
                    allLabel="Выберите объект"
                    renderOption={(o) => (
                      <span className="obj-option">
                        <span className="obj-option-name">{o.label}</span>
                        <ObjectDeptBadge status={o.status} />
                      </span>
                    )}
                  />
                  <small className="form-hint">Основное строительство (ОС) и гарантийное обслуживание (ГО)</small>
                </div>

                <div className="form-group full-width">
                  <label>Тендер (необязательно)</label>
                  <FilterDropdown
                    label=""
                    value={formData.tender_id}
                    onChange={handleTenderChange}
                    options={tenderOptions}
                    searchable
                    searchPlaceholder="Номер или описание тендера…"
                    allLabel={formParentTender ? `Как у договора: ${tenderTitle(formParentTender)}` : '— Без привязки —'}
                    disabled={!formData.object_id && availableTenders.length === 0}
                  />
                  {isDsForm && (
                    <small className="form-hint">Пусто — тендер договора. Выбирайте, только если ДС выросло из другого тендера.</small>
                  )}
                </div>

                <div className={fieldGroupCls('work_name', 'full-width')}>
                  <label>{isDsForm ? 'Предмет ДС' : 'Наименование работ'}</label>
                  <textarea
                    name="work_name"
                    rows="2"
                    value={formData.work_name}
                    onChange={handleInputChange}
                    disabled={formFrozen}
                    placeholder={formData.tender_id ? 'Подтянуто из тендера, можно отредактировать' : 'Введите наименование работ'}
                  />
                </div>

                {/* Подразделение — у договора; ДС показывают подразделение своего договора. */}
                {divisionEnabled && (
                  <div className="form-group full-width">
                    <label htmlFor="contract-form-division">Подразделение</label>
                    {isDsForm ? (
                      <small id="contract-form-division" style={{ color: 'var(--text-tertiary)' }}>
                        Как у договора: {VOR_DIVISION_LABEL[divisionOf(formParentDoc)] || 'не указано'}.
                        Меняется в договоре — у всех его ДС сразу.
                      </small>
                    ) : (
                      <select id="contract-form-division" name="division" value={formData.division} onChange={handleInputChange}>
                        <option value="">— Не указано —</option>
                        {VOR_DIVISIONS.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                      </select>
                    )}
                  </div>
                )}

                <div className="form-group full-width">
                  <label htmlFor="contract-form-lawyer">Ответственный юрист</label>
                  {/* Только действующие юристы ОСП (решение пользователя 23.11.2026); база другого не примет. */}
                  <select id="contract-form-lawyer" name="responsible_user_id" value={formData.responsible_user_id} onChange={handleInputChange}>
                    <option value="">— Не назначен —</option>
                    {lawyerChoices.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>

                {/* Признак «наш» договор (contracts.handled_by_us). Фильтра «Наши договоры» в реестре нет с 24.11.2026 (решение
                    пользователя) — отметка хранится, как и прежде, и грузится импортом Excel. */}
                <div className="form-group full-width">
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      name="handled_by_us"
                      checked={!!formData.handled_by_us}
                      onChange={(e) => setFormData(prev => ({ ...prev, handled_by_us: e.target.checked }))}
                    />
                    <span>Договор ведёт наш отдел</span>
                  </label>
                </div>

                <div className={fieldGroupCls('contract_amount')}>
                  <label>{isDsForm ? 'Сумма по ДС' : 'Сумма по договору подряда (ДП)'}</label>
                  <input type="number" step="0.01" name="contract_amount" value={formData.contract_amount} onChange={handleInputChange} disabled={formFrozen} placeholder="Ручная сумма" />
                  <small style={{ color: 'var(--text-tertiary)', marginTop: '0.25rem' }}>
                    {formData.record_type === DOC_TYPE.CHANGE
                      ? 'Новая сумма ветки целиком — она заменяет предыдущую, а не прибавляется к ней.'
                      : formData.record_type === DOC_TYPE.EXTRA
                        ? 'Стоимость дополнительных работ: после завершения ДС она прибавится к сумме договора.'
                        : 'Ручная сумма. Если в карточке применена ПСДЦ, суммой документа служит итог ПСДЦ.'}
                    {hasAppliedPsdc(editingContract) && (
                      <> Сейчас применена ПСДЦ: сумма документа — {formatMoney(editingContract.psdc_total, editingContract.currency)}; ручная сумма сохраняется и снова действует после удаления ПСДЦ.</>
                    )}
                  </small>
                </div>
                <div className={fieldGroupCls('gp_amount')}>
                  <label>Сумма по договору генподряда (ДГП)</label>
                  <input type="number" step="0.01" name="gp_amount" value={formData.gp_amount} onChange={handleInputChange} disabled={formFrozen} placeholder="Если есть" />
                  <small style={{ color: 'var(--text-tertiary)', marginTop: '0.25rem' }}>
                    {formatPercent(gpMarkup({ contract_amount: formData.contract_amount, gp_amount: formData.gp_amount }))
                      ? `Генподрядный коэффициент: ${formatPercent(gpMarkup({ contract_amount: formData.contract_amount, gp_amount: formData.gp_amount }))} (ДГП / ДП)`
                      : 'Коэффициент посчитается сам: ДГП / ДП.'}
                  </small>
                </div>
                <div className={fieldGroupCls('currency')}>
                  <label>Валюта</label>
                  <select name="currency" value={formData.currency} onChange={handleInputChange} disabled={formFrozen}>
                    {CURRENCY_OPTIONS.map(c => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div className={fieldGroupCls('vat_rate')}>
                  <label>Ставка НДС (%)</label>
                  <select name="vat_rate" value={formData.vat_rate} onChange={handleInputChange} disabled={formFrozen}>
                    {VAT_RATE_OPTIONS.map(v => (
                      <option key={v || 'none'} value={v}>{v === '' ? '— не указана —' : `${v}%`}</option>
                    ))}
                  </select>
                </div>
                <div className={fieldGroupCls('amount_includes_vat')}>
                  <label>Хранение суммы</label>
                  <select
                    name="amount_includes_vat"
                    value={formData.amount_includes_vat ? 'with' : 'without'}
                    onChange={(e) => setFormData(prev => ({ ...prev, amount_includes_vat: e.target.value === 'with' }))}
                    disabled={formFrozen}
                  >
                    <option value="with">С НДС</option>
                    <option value="without">Без НДС</option>
                  </select>
                </div>

                <div className={fieldGroupCls('warranty_retention_percent')}>
                  <label>Гарантийное удержание (%)</label>
                  <input type="number" step="0.01" name="warranty_retention_percent" value={formData.warranty_retention_percent} onChange={handleInputChange} disabled={formFrozen} />
                </div>
                <div className={fieldGroupCls('warranty_retention_period')}>
                  <label>Срок гарантийных удержаний</label>
                  <input type="text" name="warranty_retention_period" value={formData.warranty_retention_period} onChange={handleInputChange} disabled={formFrozen} placeholder="Например: 12 месяцев" />
                </div>

                <div className={fieldGroupCls('work_start_date')}>
                  <label>Начало работ</label>
                  <input type="date" name="work_start_date" value={formData.work_start_date} onChange={handleInputChange} disabled={formFrozen} />
                </div>
                <div className={fieldGroupCls('work_end_date')}>
                  <label>Окончание работ</label>
                  <input type="date" name="work_end_date" value={formData.work_end_date} onChange={handleInputChange} disabled={formFrozen} />
                </div>

                <div className="form-group">
                  <label>Дата принятия в работу ДП</label>
                  <input type="date" name="accepted_date" value={formData.accepted_date} onChange={handleInputChange} />
                </div>
                <div className="form-group">
                  <label>Дата подписания</label>
                  <input type="date" name="signed_date" value={formData.signed_date} onChange={handleInputChange} />
                </div>

                <div className={fieldGroupCls('warranty_period', 'full-width')}>
                  <label>Срок гарантии на работы</label>
                  <input type="text" name="warranty_period" value={formData.warranty_period} onChange={handleInputChange} disabled={formFrozen} placeholder="Например: 24 месяца" />
                </div>

                <div className="form-group">
                  <label>ФИО ген.директора</label>
                  <input type="text" name="gen_director_name" value={formData.gen_director_name} onChange={handleInputChange} placeholder="Необязательно" />
                </div>

                <div className="form-group">
                  <label>Телефон</label>
                  <input type="text" name="phone" value={formData.phone} onChange={handleInputChange} placeholder="Необязательно" />
                </div>

                <div className="form-group">
                  <label>Email</label>
                  <input type="text" name="email" value={formData.email} onChange={handleInputChange} placeholder="Необязательно" />
                </div>

                <div className={fieldGroupCls('bsm')}>
                  <label>БСМ</label>
                  <input type="text" name="bsm" value={formData.bsm} onChange={handleInputChange} disabled={formFrozen} placeholder="да / нет / частично / …" />
                </div>

                <div className="form-group full-width">
                  <label>Примечание</label>
                  <textarea name="notes" value={formData.notes} onChange={handleInputChange} rows={2} placeholder="Примечание (необязательно)" />
                </div>

                <div className="form-group full-width">
                  <label>Комментарии</label>
                  <textarea name="comments" value={formData.comments} onChange={handleInputChange} rows={2} placeholder="Комментарии (необязательно)" />
                </div>

                {/* Стандартные приложения объекта — только при СОЗДАНИИ договора: отмеченные
                    станут строками таблицы «Приложения к Договору» (подтянется наименование). */}
                {!editingContract && availableAttachments.length > 0 && (
                  <div className="form-group full-width">
                    <label>Приложения к Договору</label>
                    <small className="form-hint" style={{ marginBottom: '0.375rem' }}>
                      Отмеченные приложения объекта будут добавлены в таблицу договора — ответственного,
                      статус и примечание юристы заполнят сами.
                    </small>
                    <div className="attachments-multiselect">
                      <button
                        type="button"
                        className="attachments-multiselect-trigger"
                        onClick={() => setAttachmentsDropdownOpenForm(o => !o)}
                      >
                        <span>
                          {formAttachments.size === 0
                            ? 'Не выбрано'
                            : `Выбрано: ${formAttachments.size} из ${availableAttachments.length}`}
                        </span>
                        <span className="caret">{attachmentsDropdownOpenForm ? '▴' : '▾'}</span>
                      </button>
                      {attachmentsDropdownOpenForm && (
                        <div className="attachments-multiselect-menu">
                          <div className="multiselect-actions">
                            <button type="button" onClick={() => setFormAttachments(new Set(availableAttachments.map(a => a.id)))}>Все</button>
                            <button type="button" onClick={() => setFormAttachments(new Set())}>Очистить</button>
                          </div>
                          {availableAttachments.map(a => (
                            <label key={a.id} className="multiselect-row">
                              <input
                                type="checkbox"
                                checked={formAttachments.has(a.id)}
                                onChange={() => {
                                  const next = new Set(formAttachments)
                                  if (next.has(a.id)) next.delete(a.id); else next.add(a.id)
                                  setFormAttachments(next)
                                }}
                              />
                              <span className="ms-name">
                                {a.name}
                                {a.description && <span className="ms-desc"> — {a.description}</span>}
                              </span>
                              {a.link && (
                                <a href={a.link} target="_blank" rel="noopener noreferrer" className="attachment-link"
                                  onClick={(e) => e.stopPropagation()}>(ссылка)</a>
                              )}
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {!isDsForm && numberColumnsBlock && (
                <div className="ds-frozen-note cnum-block" role="alert">
                  {numberColumnsBlock}{' '}
                  {numberColumns?.failed && <button type="button" className="cnum-apply" onClick={checkNumberColumns}>Повторить</button>}
                </div>
              )}

              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => { setShowModal(false); setEditingContract(null) }}>
                  Отмена
                </button>
                <button type="submit" className="btn-primary" disabled={!isDsForm && !!numberColumnsBlock}>
                  {editingContract ? 'Сохранить' : 'Добавить'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDocsMenu && (
        <ContractDocsModal
          onClose={() => setShowDocsMenu(false)}
          onOpenStorageStructure={() => { setShowDocsMenu(false); setShowStorageStructure(true) }}
          onOpenAttachments={() => { setShowDocsMenu(false); handleOpenAttachmentsModal() }}
          onOpenImport={() => { setShowDocsMenu(false); ensureFormRefs(); setShowImportModal(true) }}
          onOpenNumbering={() => { setShowDocsMenu(false); if (!numbering.missing) refreshNumbering(); setShowNumbering(true) }}
          canImport={!isDeletedTab && canEditContracts}
          canEditTemplates={isAdmin}
          showSetup={!siteStaff}
          canEditRootPath={canEditContracts}
          onRootPathChange={setRootFolderPath}
        />
      )}

      {/* Нумерация договоров по объектам: правила и коды объектов; код задаёт администратор. */}
      {showNumbering && (
        <ContractNumberingModal
          objects={objects}
          counters={numbering.counters}
          supported={!numbering.missing}
          countersReady={numbering.supported === true}
          auto={numberAuto}
          kinds={kindsEnabled}
          canEdit={isAdmin || isSuperAdmin}
          onClose={() => setShowNumbering(false)}
          onCodeSaved={(id, code) => setObjects(prev => prev.map(o => (o.id === id ? { ...o, contract_code: code } : o)))}
        />
      )}

      {/* Справочник: как раскладывать документы по папкам в хранилище */}
      {showStorageStructure && (
        <DocStorageStructureModal
          structure={CONTRACTS_STRUCTURE}
          rootPath={rootFolderPath}
          onClose={() => setShowStorageStructure(false)}
        />
      )}

      {/* Модалка управления приложениями объектов (task 184 — без шаблонов) */}
      {showAttachmentsModal && (
        <div className="modal-overlay">
          <div className="modal oa-modal" role="dialog" aria-modal="true">
            <div className="oa-modal-header">
              <div className="oa-modal-heading">
                <h3>Стандартные приложения объекта</h3>
                <p className="oa-modal-subtitle">
                  Список приложений, которые предлагаются при заведении договора по этому объекту
                </p>
              </div>
              <button className="modal-close" onClick={() => setShowAttachmentsModal(false)} aria-label="Закрыть">×</button>
            </div>

            <div className="oa-modal-body">
              <div className="oa-field">
                <label htmlFor="oa-object">Объект</label>
                <select id="oa-object" value={attachmentsObjectId} onChange={handleAttachmentsObjectChange}>
                  <option value="">Выберите объект</option>
                  {objects.map(o => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>
              </div>

              {!attachmentsObjectId ? (
                <div className="oa-placeholder">Выберите объект, чтобы увидеть его приложения</div>
              ) : (
                <>
                  <div className="oa-section-title">
                    Приложения
                    {objectAttachments.length > 0 && <span className="oa-count">{objectAttachments.length}</span>}
                  </div>

                  {objectAttachments.length === 0 ? (
                    <div className="oa-empty">Приложений пока нет — добавьте первое в форме ниже.</div>
                  ) : (() => {
                    const oaTree = buildAppendixTree(objectAttachments, { numberField: 'number_label' })
                    return (
                    <div className="oa-table-wrap">
                      <table className="oa-table">
                        <thead>
                          <tr>
                            {canEditContracts && <th className="oa-col-drag" aria-label="Порядок"></th>}
                            <th className="oa-col-num">№ п/п</th>
                            <th>Название</th>
                            <th>Описание</th>
                            <th className="oa-col-link">Ссылка</th>
                            {canEditContracts && <th className="oa-col-act" aria-label="Действия"></th>}
                          </tr>
                        </thead>
                        <tbody>
                          {oaTree.map(node => {
                            const a = node.row
                            const isChild = node.level === 1
                            const dragOverCls = objAttDragOver?.id === a.id ? `oa-drop-${objAttDragOver.position}` : ''
                            return (
                            <tr
                              key={a.id}
                              className={`${isChild ? 'oa-row-child' : ''} ${draggedObjAtt === a.id ? 'oa-row-dragging' : ''} ${dragOverCls}`}
                              onDragOver={!canEditContracts ? undefined : (e) => {
                                e.preventDefault()
                                e.dataTransfer.dropEffect = 'move'
                                const rect = e.currentTarget.getBoundingClientRect()
                                const position = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
                                if (a.id === draggedObjAtt) { setObjAttDragOver(null); return }
                                setObjAttDragOver(prev => (prev?.id === a.id && prev?.position === position) ? prev : { id: a.id, position })
                              }}
                              onDragLeave={!canEditContracts ? undefined : () => setObjAttDragOver(prev => prev?.id === a.id ? null : prev)}
                              onDrop={!canEditContracts ? undefined : (e) => {
                                e.preventDefault()
                                const draggedId = e.dataTransfer.getData('text/plain')
                                handleObjAttDrop(draggedId, a.id)
                              }}
                            >
                              {canEditContracts && (
                                <td className="oa-col-drag">
                                  <span
                                    className="oa-handle"
                                    role="button"
                                    tabIndex={-1}
                                    draggable
                                    title="Перетащите для изменения порядка"
                                    onDragStart={(e) => {
                                      e.dataTransfer.effectAllowed = 'move'
                                      e.dataTransfer.setData('text/plain', a.id)
                                      setDraggedObjAtt(a.id)
                                    }}
                                    onDragEnd={() => { setDraggedObjAtt(null); setObjAttDragOver(null) }}
                                  >⋮⋮</span>
                                </td>
                              )}
                              <td className="oa-col-num">
                                {canEditContracts ? (
                                  <input
                                    className="oa-input oa-input-num"
                                    defaultValue={node.displayNumber}
                                    key={`oanum-${a.id}-${node.displayNumber}`}
                                    title="№ приложения (авто; можно вписать вручную)"
                                    onBlur={(e) => handleUpdateObjectAttachment(a.id, 'number_label', e.target.value)}
                                  />
                                ) : node.displayNumber}
                              </td>
                              <td className="oa-cell-name">
                                <div className="oa-name-inner">
                                  {isChild && <span className="oa-child-marker" aria-hidden>└</span>}
                                  {canEditContracts ? (
                                    <input
                                      className="oa-input"
                                      defaultValue={a.name || ''}
                                      placeholder="Название"
                                      onBlur={(e) => handleUpdateObjectAttachment(a.id, 'name', e.target.value)}
                                    />
                                  ) : <span className="oa-name-text">{a.name}</span>}
                                </div>
                              </td>
                              <td className="oa-cell-desc">
                                {canEditContracts ? (
                                  <input
                                    className="oa-input"
                                    defaultValue={a.description || ''}
                                    placeholder="Описание"
                                    onBlur={(e) => handleUpdateObjectAttachment(a.id, 'description', e.target.value)}
                                  />
                                ) : (a.description || <span className="oa-dash">—</span>)}
                              </td>
                              <td className="oa-col-link">
                                {canEditContracts ? (
                                  <input
                                    className="oa-input"
                                    defaultValue={a.link || ''}
                                    placeholder="https://…"
                                    onBlur={(e) => handleUpdateObjectAttachment(a.id, 'link', e.target.value)}
                                  />
                                ) : a.link ? (
                                  <a className="oa-item-link" href={a.link} target="_blank" rel="noopener noreferrer">Открыть</a>
                                ) : <span className="oa-dash">—</span>}
                              </td>
                              {canEditContracts && (
                                <td className="oa-col-act">
                                  <div className="oa-act-inner">
                                    {isChild ? (
                                      <button type="button" className="oa-hier" title="Поднять на верхний уровень"
                                        onClick={() => handleOutdentObjAtt(a.id)}>←</button>
                                    ) : (
                                      <button type="button" className="oa-hier" title="Сделать подпунктом предыдущего приложения"
                                        disabled={node.isFirstTopLevel || node.hasChildren}
                                        onClick={() => handleIndentObjAtt(a.id)}>→</button>
                                    )}
                                    {!isChild && (
                                      <button type="button" className="oa-hier" title="Добавить подпункт"
                                        onClick={() => handleAddChildAttachment(a.id)}>+</button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn-icon btn-delete oa-item-del"
                                      onClick={() => handleDeleteAttachment(a.id)}
                                      title="Удалить приложение"
                                      aria-label="Удалить приложение"
                                    ><TrashIcon /></button>
                                  </div>
                                </td>
                              )}
                            </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                    )
                  })()}

                  {canEditContracts && (
                    <div className="oa-add-card">
                      <div className="oa-add-title">Новое приложение</div>
                      <div className="oa-add-grid">
                        <div className="oa-field">
                          <label htmlFor="oa-name">Название *</label>
                          <input
                            id="oa-name"
                            type="text"
                            placeholder="Например: ПСДЦ"
                            value={newAttachmentName}
                            onChange={(e) => setNewAttachmentName(e.target.value)}
                          />
                        </div>
                        <div className="oa-field">
                          <label htmlFor="oa-desc">Описание</label>
                          <input
                            id="oa-desc"
                            type="text"
                            placeholder="Краткая сводка (необязательно)"
                            value={newAttachmentDescription}
                            onChange={(e) => setNewAttachmentDescription(e.target.value)}
                          />
                        </div>
                        <div className="oa-field oa-field-wide">
                          <label htmlFor="oa-link">Ссылка</label>
                          <input
                            id="oa-link"
                            type="url"
                            placeholder="https://… (необязательно)"
                            value={newAttachmentLink}
                            onChange={(e) => setNewAttachmentLink(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="oa-add-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={handleAddAttachment}
                          disabled={!newAttachmentName.trim()}
                        >+ Добавить приложение</button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setShowAttachmentsModal(false)}>
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default ContractRegistry
