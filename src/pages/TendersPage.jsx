import React, { useState, useEffect, useMemo, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { db } from '../api'
import { fetchAllRows, fetchAllRowsParallel } from '../utils/fetchAllRows'
import { chunkList } from '../utils/inChunks'
import VirtualTableBody from '../components/VirtualTableBody'
import { useRealtimeTable, changedScalarFields } from '../hooks/useRealtimeTable'
import { participantChangeAffectsCounts, createIdBatcher } from '../utils/tenderCountsLive'
import { saveAs } from 'file-saver'
import { buildTendersRegistryRows, buildTendersRegistryWorkbook } from '../utils/tendersRegistryExport'
import { IconFileSpreadsheet } from '../components/icons/BsmIcons'
import { useRole, ROLES } from '../contexts/RoleContext'
import StatusDropdown from '../components/StatusDropdown'
import TgPublishToggle from '../components/TgPublishToggle'
import { tgEventDescription, tgPatch, tgSkipSupported, tgState } from '../utils/tgPublish'
import CompletionLetterToggle from '../components/CompletionLetterToggle'
import RdCheckToggle from '../components/RdCheckToggle'
import VorDivisionChip from '../components/VorDivisionChip'
import VorDivisionFilter from '../components/VorDivisionFilter'
import FolderPathCell from '../components/FolderPathCell'
import RootFolderPathButton from '../components/RootFolderPathButton'
import DocStorageStructureModal from '../components/DocStorageStructureModal'
import TenderDocsModal from '../components/TenderDocsModal'
import { downloadLinkFile } from '../components/FileDownload'
import { fetchTemplateLinks, isWebLink } from '../services/sectionTemplates'
import { CONTRACTS_DP_TEMPLATE } from '../utils/sectionTemplateItems'
import { TENDERS_STRUCTURE } from '../utils/docStorageStructures'
import TenderCounterpartyFiles from '../components/TenderCounterpartyFiles'
import ParticipantStatusSelect from '../components/ParticipantStatusSelect'
import ConceptAgreementStep from '../components/ConceptAgreementStep'
import WinnerFromBase from '../components/WinnerFromBase'
import { hasSignedConceptAgreement } from '../services/tenderConceptAgreement'
import { COMPLETED_STATUS, completionBlockers, completionNeedsConcept } from '../utils/tenderConceptAgreement'
import ParticipantContacts from '../components/ParticipantContacts'
import ParticipantsCollapseToggle, { useParticipantsCollapsed } from '../components/ParticipantsCollapseToggle'
import '../components/ParticipantsTable.css'
import { participantStatusKey, participantStatusLabel } from '../utils/participantStatus'
import VorDocsModal from '../components/VorDocsModal'
import VorRdModal from '../components/VorRdModal'
import { VOR_RD_CATEGORIES, countVorRdDocs, countVorRdFiles } from '../services/tenderVorRd'
import { isMissingVersionColumn } from '../utils/docVersions'
import { loadSupplyProgress } from '../services/supplyPricing'
import { revisionTitle } from '../utils/supplyVorVersions'
import { fetchStoEmployees, vorResponsibleName, isMissingStoColumnError, STO_MIGRATION_HINT } from '../services/stoEmployees'
import { formatDateRange as formatShortDateRange, breakAfterDash } from '../utils/dateRange'
import DateRangeCell from '../components/DateRangeCell'
import { vorStartDate } from '../utils/vorDates'
import { VOR_DIVISION_LABEL, NO_VOR_DIVISION, vorDivisionLogPayload, vorDivisionSaveError } from '../utils/vorDivisions'
import {
  SITE_CONTACT_LINE, SITE_CONTACT_MISSING, TENDER_MAILBOX, ATTACHMENT_BLOCK,
  pickSiteContact, fillSiteContact, upgradeLetterTemplate,
} from '../utils/siteContacts'
import { fetchSiteContact, fetchObjectManagers } from '../services/siteContacts'
import { checkLetterTemplate, letterTemplateView } from '../utils/tenderLetterTemplate'
import { fetchSharedLetterTemplate, saveSharedLetterTemplate } from '../services/tenderLetterTemplate'
import { fetchCostPlanEconomists } from '../services/costPlanEconomists'
import { economistByObject, pickCostPlanResponsible } from '../utils/costPlanEconomists'
import {
  fetchSupplyEmployees, materialsResponsibleOf, isMissingMaterialsColumnError, SUPPLY_MIGRATION_HINT,
  MATERIALS_PRIORITY_OPTIONS, MATERIALS_PRIORITY_LABEL, personInitials,
} from '../services/supplyEmployees'
import PaperclipIcon from '../components/icons/PaperclipIcon'
import FilterDropdown from '../components/FilterDropdown'
import IconTile from '../components/IconTile'
import { IconHardHat, IconShieldCheck, IconPackage, IconChevronDown, IconBuilding } from '../components/icons/TenderHubIcons'
import {
  IconObject, IconTag, IconUser, IconColumns, IconColumnsWide,
  IconJoint, IconOther, IconFolderTree, IconDocsStack, IconSearch,
} from '../components/icons/ToolbarIcons'
import { TENDER_DEPARTMENTS, departmentConfig, objectDeptBadge, tenderObjectName, isConstructionTender } from '../utils/tenderDepartments'
import {
  DEPARTMENT_KEYS, canMoveTender, departmentShort, moveNotes, moveProblem, objectsForDepartment, rowInRegistry, statusInDepartment,
  tenderDepartmentKey,
} from '../utils/tenderMove'
import {
  LEGACY_COMPACT_KEY, LEGACY_FILTERS_KEY, REGISTRY_COMPACT_KEY, REGISTRY_FILTERS_KEY, allDeptsSelected, deptFromParam,
  deptsColumns, deptsQueryFilter, deptsStatuses, deptsTitle, loadDepts, readWithLegacy, rowHasVorPhase, rowIsConstruction,
  saveDepts, statusesForDepts, tabForDepts, tenderInDepts, toggleDept,
} from '../utils/tenderDeptSelection'
import { moveMaterialsWithParent } from '../services/tenderMove'
import {
  mainTenderStatuses, initialMainTenderStatus, shownMainTenderStatus, isClosedMainStatus, RESTART_STATUS, TENDER_PROCEDURE_STATUS,
} from '../utils/tenderStatuses'
import {
  RESTART_LINK_FIELD, buildRestartIndex, hasRestartLink, restartLinkDescription, restartSourceCandidates, restartSourceLabel,
  restartTargetId,
} from '../utils/tenderRestart'
import TenderRestartMark from '../components/TenderRestartMark'
import TenderRestartDialog from '../components/TenderRestartDialog'
import { weekKey } from '../utils/weeks'
import { TENDER_DUTY_NAMES, DUTY_OVERRIDE_KEY, parseDutyOverride, currentDuty } from '../utils/tenderDuty'
import TenderCallReminder from '../components/TenderCallReminder'
import TenderLaunchChecklist from '../components/TenderLaunchChecklist'
import { LAUNCH_CHECKLIST_EVENT, launchChecklistLogEntry, launchChecklistRequired } from '../utils/tenderLaunchChecklist'
import { tenderNotesAccess } from '../utils/tenderNotesAccess'
import BidRequestsBlock from '../components/contractor/BidRequestsBlock'
import { loadPendingRequestCounts, loadSupplyRequestCounts } from '../services/contractorBids'
import { copyToClipboard } from '../utils/clipboard'
import { reorderSiblings } from '../utils/appendixTree'
import { sanitizeUserText, sanitizeDeep } from '../utils/text'
import { diffWords } from '../utils/textDiff'
import { describeSupabaseError, isAuthError, SESSION_EXPIRED_MESSAGE } from '../utils/supabaseError'
import { useIsPhone } from '../hooks/useMediaQuery'
import useBodyClass from '../hooks/useBodyClass'
import ClampText from '../components/ClampText'
import PersonName from '../components/PersonName'
import { tenderWinnersOf } from '../utils/tenderWinners'
import BlacklistMark from '../components/BlacklistMark'
import { IconPencil, IconTrash, IconRestore, IconLetter, IconDownload, IconTrophy, IconCheck } from '../components/icons/ActionIcons'
import '../components/Tenders.css'
import '../components/TendersRegistryPolish.css'
// Общий рабочий стиль разделов (docs/UI_GUIDELINES.md) — после стилей страницы.
import '../styles/fonts.css'
import '../styles/workUi.css'

// «Дежурный по тендерам»: ротация и ручная замена — src/utils/tenderDuty.js
// (показывается и в «ВОРах и РД»).
// Сколько копить события по участникам, прежде чем перечитать счётчики затронутых тендеров.
const COUNTS_LIVE_DELAY_MS = 1500
// Реестр тендеров на материалы длиннее — только видимые строки (renderMaterialsRow).
const VIRTUAL_MATERIALS_FROM = 120
// Реестр основного строительства (и других направлений) — так же, с того же числа строк (renderMainRow).
const VIRTUAL_MAIN_FROM = 120
const isPhoneWidth = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 640px)').matches

const TENDER_RESPONSIBLES = TENDER_DUTY_NAMES
const RESPONSIBLE_OVERRIDE_KEY = DUTY_OVERRIDE_KEY

// Номер, под которым тендер знают люди. Тендер на материалы — отдельная запись
// со своим номером из общей последовательности (обычно основной + 1, но номера
// «съедают» и параллельные, и неудачные вставки), поэтому показываем номер
// основного тендера: в «Тендерах» и «Тендерах на материалы» он один и тот же.
function tenderNumberOf(t) {
  return t?.parent_tender?.public_tender_number ?? t?.public_tender_number ?? null
}

// Дата и время правки для истории примечаний: «24.07.2026, 14:05».
function formatDateTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('ru-RU') + ', ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

const PencilIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
)

// Текст примечания из записи истории. Примечание участника хранится объектом
// { tc_id, cp_name, text }, примечание тендера — простой строкой.
function noteHistoryText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') return value.text || ''
  return String(value)
}

const HistoryIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3 3v5h5" />
    <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" />
    <path d="M12 7v5l3 2" />
  </svg>
)

// Поля тендера для реестра и формы редактирования.
const TENDER_LIST_SELECT = '*, objects(name, status, address, map_link), winner:counterparties!winner_counterparty_id(id, name, status), tender_winners(counterparty_id, scope_note, counterparties(id, name, status)), responsible_contact:contacts!responsible_contact_id(id, full_name), cost_plan_responsible:contacts!cost_plan_responsible_id(id, full_name), vor_responsible:contacts!vor_responsible_id(id, full_name), materials_tender:tenders!parent_tender_id(id, status, summary_proposal_link, cost_plan_status, cost_plan_link, materials_proposal_deadline, materials_proposal_link)'

function TendersPage({ tenderType = 'main' }) {
  const isMaterialsView = tenderType === 'materials'
  // Направления реестра основных тендеров (08.12.2026, utils/tenderDeptSelection.js): ОС, ГО, совместные и прочие — в одном
  // реестре, выбор — переключателем в шапке, хранится в браузере (при первом входе — только ОС). ?dept=<направление>
  // (старый адрес /tenders/warranty|joint|other) выбирает только его. У «Тендеров на материалы» выбора нет — они ведутся
  // только по основному строительству.
  const [searchParams, setSearchParams] = useSearchParams()
  const [depts, setDepts] = useState(() => (isMaterialsView
    ? ['construction']
    : deptFromParam(searchParams.get('dept')) || loadDepts()))
  const deptsKey = depts.join(',')
  const deptCols = deptsColumns(depts)
  const hasConstruction = !isMaterialsView && depts.includes('construction')
  const multiDept = !isMaterialsView && depts.length > 1
  // Направление шапки (общая папка) и нового тендера по умолчанию: ОС, если оно выбрано, иначе первое выбранное.
  const primaryDept = depts.includes('construction') ? 'construction' : depts[0]
  // Направление нового тендера — поле «Направление» формы.
  const [newDeptDraft, setNewDeptDraft] = useState(primaryDept)
  // Общий рабочий стиль (workUi.css) — у всего реестра (с 08.12.2026 и у ГО с совместными: один реестр) и у «Тендеров на
  // материалы». Ветки без него (uiWork = false) остаются для отката.
  const uiWork = true
  useBodyClass('ui-work-portal', uiWork)
  // Плотный вариант рабочего стиля — реестр основных тендеров (TendersRegistryPolish.css, .tp-dense): 13/18 в таблице,
  // шапка в одну строку.
  const denseRegistry = uiWork && !isMaterialsView
  // Подразделение ВОР (плашка под описанием и фильтр в заголовке) — когда выбрано ОС: в «ВОРах и РД» только тендеры
  // основного строительства (плашка в строке — только у них, isConstructionTender).
  const divisionUi = denseRegistry && hasConstruction
  const { scopedObjectIds, userProfile, isAdmin, canEdit, canView, role } = useRole()
  // Цены снабжения подрядчикам на сайте открывает инженер ОСП или администратор — в «Тендерах на материалы», по позициям (решение
  // пользователя 25.11.2026, миграция 20270303; база других не пускает). Снабжению и остальным кнопки нет.
  const supplyEngineer = isMaterialsView && (isAdmin || role === 'engineer')
  // task 333: гейт add/edit/delete для раздела «tenders»
  // Тендеры на материалы — отдельный раздел прав (снабжение, миграция 20260924):
  // правка этого списка разрешается и правом tenders_materials.
  const canEditTenders = canEdit('tenders') || (tenderType === 'materials' && canEdit('tenders_materials'))
  // Карточка тендера закрыта тому, у кого нет доступа к самим тендерам: у
  // снабжения открыт только список материалов.
  const canOpenTenderCard = canView('tenders')
  // Галочку «Публикация в ТГ» ставит и экономист ОСП — даже без права править
  // тендеры: публикацию в Telegram-канале ведёт он. role — эффективная роль
  // (с учётом «Просмотра от имени роли» у администратора).
  const canToggleTgPublished = canEditTenders || role === ROLES.ECONOMIST
  // Подразделение ВОР под описанием работ — то же поле, что в «ВОРах и РД», и
  // правит его тот же круг, что там: правка «Тендеров» или «ВОРов и РД».
  const canEditVorDivision = canEdit('tenders') || canEdit('vors')
  // «Перезапуск»: какой прежний тендер перезапущен каким новым (решение пользователя 18.11.2026) — в «Основном строительстве».
  // С 19.11.2026 связь указывают у номера НОВОГО тендера («+ перезапуск») и в форме нового тендера; статус «Перезапуск» у
  // прежнего ставится сразу, без окна. Колонки tenders.restarted_by_tender_id ещё нет (миграция 20270217) — связей нет.
  const restartLinkUi = hasConstruction
  // Телефон: список рендерим карточками вместо широкой таблицы
  const isPhone = useIsPhone()
  // Сотрудник, привязанный к объектам, не видит элементы работы с подрядчиками: «Дежурный по тендерам», «Шаблон
  // письма», «Копировать email» — и внутренние примечания. Исключение (04.12.2026, utils/tenderNotesAccess.js):
  // руководитель строительства в основном строительстве видит примечания тендера и участников только для чтения.
  const isScopedManager = scopedObjectIds.length > 0
  // Примечания — по направлению строки: в реестре бывают выбраны несколько направлений, а исключение для руководителя
  // строительства действует только у основных тендеров ОС. «Тендеры на материалы» — не основные тендеры ОС.
  const notesFor = (tender) => tenderNotesAccess({
    role, scoped: isScopedManager, canEditTenders, construction: !isMaterialsView && rowIsConstruction(tender),
  })
  const matNotes = notesFor(null)
  const matHideNotes = !matNotes.visible
  const matCanEditNotes = matNotes.editable
  // Сохранение настроенных фильтров: при переходе в тендер и возврате назад
  // страница перемонтируется — читаем сохранённую выборку из localStorage, чтобы
  // она не сбрасывалась. Ключ один на реестр основных тендеров (все направления; при первом входе — перенос из прежнего
  // ключа ОС) и свой у «Тендеров на материалы».
  const filtersStorageKey = isMaterialsView ? `tenders-filters:${tenderType}:construction` : REGISTRY_FILTERS_KEY
  const [savedFilters] = useState(() => {
    try {
      const raw = isMaterialsView
        ? localStorage.getItem(filtersStorageKey)
        : readWithLegacy(REGISTRY_FILTERS_KEY, LEGACY_FILTERS_KEY)
      const parsed = raw ? JSON.parse(raw) : null
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch { return {} }
  })
  const [tenders, setTenders] = useState([])
  // «Перезапуск»: какой тендер какие прежние заменил — по списку раздела (все вкладки читают один список).
  const restartIndex = useMemo(() => buildRestartIndex(tenders), [tenders])
  // «Перезапуск» в форме нового тендера: в «Основном строительстве», у кого правка тендеров (прежнему ставится статус), и когда
  // колонка ссылки есть (20270217: реестр читает tenders через «*», в строке её видно). Иначе блока в форме нет.
  const restartOnCreateUi = restartLinkUi && canEditTenders && newDeptDraft === 'construction' && tenders.some(hasRestartLink)
  const [objects, setObjects] = useState([])
  const [counterparties, setCounterparties] = useState([])
  const [responsibleContacts, setResponsibleContacts] = useState([])
  // Ручная замена «Ответственного по тендерам» (app_settings): { week, name } | null
  const [responsibleOverride, setResponsibleOverride] = useState(null)
  const [respMenuOpen, setRespMenuOpen] = useState(false)
  // task 393: документы «ВОРы и РД» (S3, категория 'vor')
  const [vorDocsModalTenderId, setVorDocsModalTenderId] = useState(null)
  // Справочник «Структура хранения документов» + корень хранилища, который в
  // нём показывается (значение поднимается из RootFolderPathButton).
  const [showStorageStructure, setShowStorageStructure] = useState(false)
  // «Документы раздела» — окно с материалами и инструментами. Не вкладка
  // реестра: рядом со статусами тендеров ей не место.
  const [showDocsMenu, setShowDocsMenu] = useState(false)
  // С какой вкладки открыть это окно: у совместных тендеров есть кнопка
  // «Инструкция», которая ведёт сразу в их раздел инструкции.
  const [docsInitialTab, setDocsInitialTab] = useState(null)
  // Объект, с которого открыть вкладку «Контакт площадки» (из письма без контакта).
  const [docsSiteObjectId, setDocsSiteObjectId] = useState(null)
  // Справочник сотрудников сметно-технического отдела.
  // Предпросмотр вторничного напоминания — кнопка в шапке только у администратора.
  const [reminderPreview, setReminderPreview] = useState(false)
  const [rootFolderPath, setRootFolderPath] = useState('')
  const [vorDocCounts, setVorDocCounts] = useState({}) // tenderId → число документов
  // Расценка снабжением на сайте: основной тендер → { positions, priced } (миграция 20261020; нет — пусто).
  const [supplyProgress, setSupplyProgress] = useState(() => new Map())
  // task 397: документы «Тендерный пакет» (S3, категория 'tender_package')
  const [packageDocsModalTenderId, setPackageDocsModalTenderId] = useState(null)
  const [packageDocCounts, setPackageDocCounts] = useState({}) // tenderId → число документов
  const [loading, setLoading] = useState(true)
  const [exportingRegistry, setExportingRegistry] = useState(false)
  const [showModal, setShowModal] = useState(false)
  // «Ответственный СТО» в форме тендера — отдельным состоянием, не в formData:
  // formData целиком уходит в UPDATE, а колонок vor_sto_* до миграции 20260922 нет.
  const [vorStoDraft, setVorStoDraft] = useState('')
  const [stoEmployees, setStoEmployees] = useState([])
  const [stoLoadError, setStoLoadError] = useState(null)
  // Тендеры на материалы: ответственный — только сотрудник снабжения (миграция 20260925).
  const [supplyEmployees, setSupplyEmployees] = useState([])
  const [supplyLoadError, setSupplyLoadError] = useState(null)
  // task 212: 'all' | <status> | 'template' | 'deleted'.
  // Вкладку «Шаблон письма» не восстанавливаем — это режим редактирования, а не
  // выборка тендеров; в остальных случаях возвращаем сохранённую вкладку.
  // У ОС сохранённая вкладка или фильтр «Заявка на тендер» — теперь «Подготовка ВОР» (utils/tenderStatuses.js).
  // Вкладка статуса, которого нет у выбранных направлений, — «Все тендеры» (tabForDepts).
  const [activeTab, setActiveTab] = useState(() => (
    typeof savedFilters.activeTab === 'string' && savedFilters.activeTab !== 'template'
      ? (isMaterialsView ? savedFilters.activeTab : tabForDepts(savedFilters.activeTab, depts))
      : 'all'
  ))
  // task 232/233: статус-вкладки скрыты под кнопкой «Статусы тендеров»
  const [statusMenuOpen, setStatusMenuOpen] = useState(false)
  const [editingTender, setEditingTender] = useState(null)
  const [expandedTenderId, setExpandedTenderId] = useState(null)
  // Раскрытые адреса объектов в реестре (плотный вариант): id тендеров. Не
  // сохраняется — после перезагрузки адреса снова свёрнуты.
  const [openAddressIds, setOpenAddressIds] = useState(() => new Set())
  const toggleAddress = (tenderId) => setOpenAddressIds(prev => {
    const next = new Set(prev)
    if (next.has(tenderId)) next.delete(tenderId)
    else next.add(tenderId)
    return next
  })
  const [tenderCounterparties, setTenderCounterparties] = useState({})
  // Идентификаторы тендеров, у которых список контрагентов сейчас грузится
  // (чтобы при раскрытии показать индикатор загрузки, а не «контрагентов нет»).
  const [loadingCounterparties, setLoadingCounterparties] = useState(() => new Set())
  // task 427: DnD-перестановка участников
  const [draggedTc, setDraggedTc] = useState(null) // { tenderId, id }
  const [tcDragOver, setTcDragOver] = useState(null) // { id, position }
  // Сводка по каждому тендеру: { tenderId: { total, proposalProvided } }
  const [tenderProposalCounts, setTenderProposalCounts] = useState({})
  // Заявки подрядчиков с сайта, ждущие решения (миграция 20261102): { tenderId: число }.
  const [bidRequestCounts, setBidRequestCounts] = useState({})
  // Подрядчики, которые просят цены снабжения (миграции 20270301, 20270303): { id основного тендера: число } — только в «Тендерах на
  // материалы» у инженера ОСП и администратора; решение — в расценке, столбец «Цены подрядчику».
  const [supplyRequestCounts, setSupplyRequestCounts] = useState({})
  // Сколько тендеров осталось без счётчика участников из-за ошибки запроса —
  // чтобы пустое место в колонке не выглядело как «участников нет».
  const [countsFailed, setCountsFailed] = useState(0)
  // Примечание участника: явное редактирование (одна строка за раз) и хронология правок
  const [notesEdit, setNotesEdit] = useState(null) // { tcId, draft } | null
  const [savingNotes, setSavingNotes] = useState(false)
  // Примечание самого тендера в раскрытии — то же поведение, что у примечания
  // участника: явное редактирование и хронология правок.
  const [tenderNotesEdit, setTenderNotesEdit] = useState(null) // { tenderId, draft } | null
  // scope различает две истории: примечание участника и примечание тендера.
  const [notesHistoryFor, setNotesHistoryFor] = useState(null) // { tenderId, scope, tcId?, title } | null
  const [notesHistoryRows, setNotesHistoryRows] = useState([])
  const [notesHistoryLoading, setNotesHistoryLoading] = useState(false)
  const [copiedEmailsTenderId, setCopiedEmailsTenderId] = useState(null)
  // Галочка «Свернуть всё» над участниками раскрытого тендера — одна на все тендеры, помнится в браузере.
  const [cpCollapsed, setCpCollapsed] = useParticipantsCollapsed()
  const [editingResponsibleTenderId, setEditingResponsibleTenderId] = useState(null)
  const [showAddCounterpartyModal, setShowAddCounterpartyModal] = useState(false)
  const [selectedTenderForCounterparty, setSelectedTenderForCounterparty] = useState(null)
  const [counterpartySearchQuery, setCounterpartySearchQuery] = useState('')
  const [counterpartyWorkTypeFilter, setCounterpartyWorkTypeFilter] = useState('')
  const [selectedCounterpartyIds, setSelectedCounterpartyIds] = useState([])
  const [showWinnerModal, setShowWinnerModal] = useState(false)
  const [tenderForWinnerSelection, setTenderForWinnerSelection] = useState(null)
  // Окно «Тендер № N — перезапуск тендера»: новый тендер, у которого отмечают, какие прежние он перезапускает.
  const [restartFor, setRestartFor] = useState(null)
  // Чек-лист запуска тендерной процедуры (utils/tenderLaunchChecklist.js): тендер ОС, которому выбрали «Идет тендерная
  // процедура». Пока окно открыто, статус прежний.
  const [launchChecklistFor, setLaunchChecklistFor] = useState(null)
  // Форма «Добавить новый тендер»: новый — перезапуск прежнего (решение пользователя 19.11.2026). '' — не перезапуск;
  // restartSourceId — какой прежний тендер он заменяет (обязателен, когда галочка стоит).
  const [restartOn, setRestartOn] = useState(false)
  const [restartSourceId, setRestartSourceId] = useState('')
  const [conceptSignedCount, setConceptSignedCount] = useState(0)
  // task 215: несколько победителей — массив { counterparty_id, scope_note }
  const [selectedWinners, setSelectedWinners] = useState([])
  const [showLetterModal, setShowLetterModal] = useState(false)
  const [generatedLetter, setGeneratedLetter] = useState('')
  const [letterCopied, setLetterCopied] = useState(false)
  // Предупреждение о контакте площадки в окне письма: { level: 'warn' | 'error', text, objectId } | null.
  const [letterNotice, setLetterNotice] = useState(null)
  // Окно письма ОС (30.10.2026): вместо «Закрыть» — «Скачать ДП», файл по ссылке «Шаблон ДП» из «Документов
  // раздела» → «Материалы» (app_settings, та же ссылка, что в «Договорах и ДС»). Ссылка читается при каждом
  // открытии окна. state — loading | ready | error; error — почему файл не скачался.
  // Направление тендера, для которого открыто окно письма: «Скачать ДП» и общий шаблон — только у ОС.
  const [letterDept, setLetterDept] = useState('construction')
  const letterDpShown = !isMaterialsView && letterDept === 'construction'
  const [letterDp, setLetterDp] = useState({ state: 'loading', link: '', busy: false, error: '' })

  const DEFAULT_LETTER_TEMPLATE = `Тема письма: Объект {object_name} / Тендер № {tender_number} / Приглашение на участие в тендере на выполнение работ {work_description}

Уважаемые руководители!

ООО «СУ-10» уведомляет о проведении тендера № {tender_number} на выбор подрядчика на {work_description} для объекта: «{object_name}».

В связи с этим, мы приглашаем вашу компанию принять участие в тендере и предоставить свои предложения для рассмотрения.
Срок подачи заявок на участие в тендере: {start_date}-{end_date} гг.

Для получения дополнительных разъяснений и уточнений вы можете связаться с нами по телефону {employee_phone} или отправить запрос на электронную почту ${TENDER_MAILBOX}, в теле письма указать по какому тендеру и объекту обращаетесь.
${SITE_CONTACT_LINE}

Мы рассчитываем на плодотворное сотрудничество и надеемся на участие вашей компании в тендере.

${ATTACHMENT_BLOCK}
{tender_package_link}

С уважением,
{employee_position} ООО "СУ-10"
{employee_name}
Телефон для связи: {employee_phone}
Почта: ${TENDER_MAILBOX}`

  // Ключ версионный: в шаблон добавлены тема письма и № тендера (v2), строка о выезде
  // на объект с контактом площадки (v3), общий ящик tender.osp@su10.ru вместо почты
  // ответственного и пояснение к тендерной документации (v4). Сохранённый раньше шаблон
  // не выбрасывается: upgradeLetterTemplate дописывает в него новое, правки остаются.
  const LETTER_TEMPLATE_KEY = 'letterTemplate:v4'
  const [letterTemplate, setLetterTemplate] = useState(() => {
    try {
      return localStorage.getItem(LETTER_TEMPLATE_KEY)
        || upgradeLetterTemplate(localStorage.getItem('letterTemplate:v3') || localStorage.getItem('letterTemplate:v2'))
        || DEFAULT_LETTER_TEMPLATE
    } catch {
      return DEFAULT_LETTER_TEMPLATE
    }
  })
  const [templateSaved, setTemplateSaved] = useState(false)
  // Общий шаблон письма ОС (18.11.2026): один на всех, в app_settings, меняет администратор. Остальные
  // направления и ОС, пока общий не сохранён, — как раньше: свой шаблон в браузере (letterTemplate).
  // Вкладка «Шаблон письма» — общий шаблон, когда выбрано ОС; письмо — по направлению своего тендера (currentLetterTemplate).
  const sharedTemplateOn = hasConstruction
  // state: loading | ready | error; text = null — общий шаблон не задан.
  const [sharedTemplate, setSharedTemplate] = useState({ state: 'loading', text: null, updatedAt: null, error: '' })
  const sharedTemplateRef = useRef(null)
  // Черновик администратора: null — поле не трогали (показываем сохранённое). Отдельно от прочитанного из
  // базы: ответ, пришедший позже, не затирает набранное.
  const [templateDraft, setTemplateDraft] = useState(null)
  const [templateBusy, setTemplateBusy] = useState(false)
  const [templateError, setTemplateError] = useState('')
  // Фильтры множественного выбора: пустой массив = фильтр не применён.
  const [objectFilter, setObjectFilter] = useState(() => Array.isArray(savedFilters.objectFilter) ? savedFilters.objectFilter : [])
  const [responsibleFilter, setResponsibleFilter] = useState(() => Array.isArray(savedFilters.responsibleFilter) ? savedFilters.responsibleFilter : [])
  const [statusFilter, setStatusFilter] = useState(() => (Array.isArray(savedFilters.statusFilter)
    ? (isMaterialsView ? savedFilters.statusFilter : statusesForDepts(savedFilters.statusFilter, depts))
    : []))
  // Тендеры на материалы: фильтр по приоритету ('high' | 'medium' | 'low' | '__none__').
  const [priorityFilter, setPriorityFilter] = useState(() => Array.isArray(savedFilters.priorityFilter) ? savedFilters.priorityFilter : [])
  // Основное строительство: фильтр по подразделению ВОР (коды, NO_VOR_DIVISION —
  // «Не указано») — в заголовке «Описание работ». Пусто — все, в том числе без подразделения.
  const [divisionFilter, setDivisionFilter] = useState(() => Array.isArray(savedFilters.divisionFilter) ? savedFilters.divisionFilter : [])
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState(() => typeof savedFilters.searchQuery === 'string' ? savedFilters.searchQuery : '')
  // Компактный вид: скрывает столбцы «ВОРы и РД», «План затрат», «Тендер на материалы», «Сводная КП»
  // и сохраняется в localStorage: один ключ на реестр основных тендеров (перенос из прежнего ключа ОС), свой — у материалов.
  const compactStorageKey = isMaterialsView ? `tenders-compact-view:${tenderType}:construction` : REGISTRY_COMPACT_KEY
  const [compactView, setCompactView] = useState(() => {
    try {
      return (isMaterialsView
        ? localStorage.getItem(compactStorageKey)
        : readWithLegacy(REGISTRY_COMPACT_KEY, LEGACY_COMPACT_KEY)) === '1'
    } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem(compactStorageKey, compactView ? '1' : '0') } catch { /* noop */ }
  }, [compactView, compactStorageKey])
  // Родительский тендер при создании дочернего тендера на материалы (preselect)
  const [materialsParentTender, setMaterialsParentTender] = useState(null)
  // Новый тендер основного строительства: ответственным за план затрат сразу ставится экономист ОСП объекта
  // (cost_plan_economists, миграция 20261110), пока человек сам не выбрал другого (costPlanTouched).
  // costPlanEconomists: Map<object_id, contact_id>; null — не загружены или базы без миграции.
  const [costPlanEconomists, setCostPlanEconomists] = useState(null)
  const [costPlanTouched, setCostPlanTouched] = useState(false)
  const [sortField, setSortField] = useState(() => savedFilters.sortField || 'start_date') // 'start_date' | 'end_date'
  const [sortOrder, setSortOrder] = useState(() => savedFilters.sortOrder || 'desc') // 'asc' | 'desc'
  // Сохраняем настроенные фильтры при каждом изменении — восстановятся при
  // возврате со страницы тендера (см. savedFilters выше). Эффект объявлен ПОСЛЕ
  // sortField/sortOrder: массив зависимостей вычисляется сразу, а до их
  // объявления они в TDZ (иначе ReferenceError и белый экран при рендере).
  useEffect(() => {
    try {
      localStorage.setItem(filtersStorageKey, JSON.stringify({
        activeTab, searchQuery, objectFilter, responsibleFilter, statusFilter, priorityFilter, divisionFilter, sortField, sortOrder,
      }))
    } catch { /* noop */ }
  }, [filtersStorageKey, activeTab, searchQuery, objectFilter, responsibleFilter, statusFilter, priorityFilter, divisionFilter, sortField, sortOrder])
  const [formData, setFormData] = useState({
    object_id: '',
    work_description: '',
    status: isMaterialsView ? 'Не начат' : initialMainTenderStatus(primaryDept),
    start_date: '',
    end_date: '',
    tender_package_link: '',
    responsible_contact_id: '',
    cost_plan_link: '',
    cost_plan_responsible_id: '',
    vor_link: '',
    vor_responsible_id: '',
    vor_start_date: '',
    vor_end_date: '',
    tender_start_date: '',
    tender_end_date: '',
    summary_proposal_link: '',
    notes: '',
  })
  // Отдельное состояние поля «Наименование объекта» в направлении «прочее»:
  // это свободный текст, который при сохранении раскладывается либо в object_id
  // (если совпал с объектом реестра), либо в custom_object_name.
  const [objectNameInput, setObjectNameInput] = useState('')

  // Шапка по выбранным направлениям (utils/tenderDeptSelection.js): одно — его заголовок, плитка и тон, как у прежнего
  // раздела; несколько — «Тендеры — …» с плиткой раздела «Тендеры». Справочник направлений — utils/tenderDepartments.js.
  const pageTitle = isMaterialsView ? 'Тендеры на материалы' : deptsTitle(depts)
  // Общая папка хранилища — своя у каждого направления: у ОС, ГО, совместных, прочего и материалов разные папки в сети.
  // Выбрано несколько — папка ОС (если оно выбрано) или первого выбранного.
  const rootFolderKey = `tenders_root_folder_path:${isMaterialsView ? 'materials' : primaryDept}`
  const rootFolderTitle = (isMaterialsView ? pageTitle : departmentConfig(primaryDept).title).replace(/^Тендеры\s*—\s*/, '')
  // Иконка в шапке — своя на каждое направление, как у пунктов бокового меню.
  const HeaderIcon = isMaterialsView
    ? IconPackage
    : multiDept
      ? IconBuilding
      : { construction: IconHardHat, warranty: IconShieldCheck, joint: IconJoint, other: IconOther }[depts[0]]
  const headerTone = isMaterialsView ? 'sand' : multiDept ? 'rose' : departmentConfig(depts[0]).tone

  // Перенос тендера в другой раздел (utils/tenderMove.js): администратор в форме правки основного тендера выбирает
  // раздел. Пока выбран другой раздел, поле объекта и статусы формы — по правилам раздела назначения, а объекты для
  // них — все объекты реестра (moveObjects; список страницы отобран по статусу объектов своего раздела).
  const [deptDraft, setDeptDraft] = useState(null)
  const [moveObjects, setMoveObjects] = useState(null)
  const [moveObjectsError, setMoveObjectsError] = useState('')
  const canMoveEditing = isAdmin && !isMaterialsView && canMoveTender(editingTender)
  const moveFrom = tenderDepartmentKey(editingTender)
  const moveTarget = canMoveEditing && deptDraft && deptDraft !== moveFrom ? deptDraft : null
  // Направление формы — тендера, а не страницы: правка — направление тендера (или раздел переноса), новый тендер — поле
  // «Направление». Форма из карточки (?edit=) открывает тендер любого направления, в реестре — несколько направлений.
  const formDeptKey = isMaterialsView ? 'construction' : editingTender ? (moveTarget || moveFrom) : newDeptDraft
  const formDept = departmentConfig(formDeptKey)
  const formObjects = isMaterialsView
    ? objects
    : objectsForDepartment(moveTarget ? (moveObjects || []) : objects, formDeptKey)
  // Примечание в форме — по направлению её тендера.
  const formNotes = notesFor({ department: formDeptKey })
  // Объект тендера не подходит разделу назначения (ОС ↔ ГО) — список показывает «Выберите объект», а под ним причина.
  const moveObjectDropped = !!moveTarget && !!moveObjects && !!formData.object_id
    && !formObjects.some(o => o.id === formData.object_id)
  const moveObjectDroppedName = moveObjectDropped
    ? ((moveObjects || []).find(o => o.id === formData.object_id)?.name || editingTender?.objects?.name || '—')
    : ''

  // Объект обязателен везде, кроме «прочего»: там встречаются общехозяйственные
  // закупки, не привязанные к стройплощадке.
  const objectRequired = isMaterialsView ? true : formDept.requireObject
  // Смешанный список объектов показываем с бейджем отдела — иначе одноимённые
  // объекты ОС и ГО в одном списке не различить.
  const showObjectDeptBadge = !isMaterialsView && (multiDept || departmentConfig(depts[0]).objectStatus === null)
  const formObjectDeptBadge = !isMaterialsView && formDept.objectStatus === null
  // «Прочее»: наименование объекта можно вписать руками, минуя реестр объектов.
  const allowCustomObject = !isMaterialsView && !!formDept.allowCustomObject
  // Введённое имя, совпавшее с объектом реестра (без учёта регистра и пробелов):
  // тогда тендер привязывается к объекту, а не хранит текст.
  const matchedObjectByName = (() => {
    const q = objectNameInput.trim().toLowerCase()
    if (!q) return null
    return formObjects.find(o => (o.name || '').trim().toLowerCase() === q) || null
  })()

  // У основного строительства «Заявки на тендер» нет: новый тендер — сразу «Подготовка ВОР». Статусы строки — по её
  // направлению; вкладки и фильтр — объединение по выбранным направлениям (deptsStatuses).
  // Статусы в форме правки: при переносе — раздела назначения («Заявка на тендер» в ОС становится «Подготовкой ВОР»).
  const formStatusOptions = mainTenderStatuses(formDeptKey)
  const formStatusValue = moveTarget ? statusInDepartment(formData.status, moveTarget) : formData.status
  // Отдельный набор статусов для тендеров на материалы — не пересекается со статусами основного тендера.
  // «Не требуется» — финальный статус (материалы закупать не требуется), считается как завершённый.
  const materialsStatusOptions = ['Не начат', 'В работе', 'Завершён', 'Не требуется']
  // Черновики полей дочернего тендера на материалы в форме основного тендера.
  // Обе вкладки («Тендеры» и «Тендеры на материалы») читают одну и ту же запись,
  // поэтому правка отсюда видна и там — синхронизировать нечего.
  const [materialsStatusDraft, setMaterialsStatusDraft] = useState('Не начат')
  const [materialsLinkDraft, setMaterialsLinkDraft] = useState('')
  const currentStatusOptions = isMaterialsView ? materialsStatusOptions : deptsStatuses(depts)
  // Для тендеров на материалы «завершённые» — это «Завершён» и «Не требуется»
  // (а также старое значение «Не нужно» — для обратной совместимости).
  // Для основных тендеров — «Завершен» и «Перезапуск» (процедура закончена, тендер перезапущен другим).
  const isCompletedStatus = (status) => isMaterialsView
    ? (status === 'Завершён' || status === 'Не требуется' || status === 'Не нужно')
    : isClosedMainStatus(status)
  // Статус нового тендера направления.
  const initialStatusFor = (deptKey) => (isMaterialsView ? 'Не начат' : initialMainTenderStatus(deptKey))

  const getCounterpartyStatusLabel = participantStatusLabel

  useEffect(() => {
    // Сразу — только то, что нужно для таблицы. Счётчики КП и документов идут после
    // тендеров и только по ним (fetchTenders), а справочник контрагентов (тысячи
    // строк) — при первом открытии окна «Добавить контрагента».
    Promise.all([
      fetchObjects(),
      fetchResponsibleContacts(),
    ])
  }, [tenderType])
  // Тендеры — при каждой смене выбранных направлений: запрос отбирает их в базе.
  useEffect(() => {
    fetchTenders()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deptsKey, tenderType])

  // Выбор направлений: хранится в браузере; ?dept= в адресе — только это направление (параметр убирается, остальные —
  // ?edit=<id> из карточки — остаются). Смена выбора: вкладка и фильтр статусов, которых нет у выбранных направлений,
  // сбрасываются, объекты фильтра без тендеров в новом списке — убираются после загрузки (иначе пустая таблица без видимой
  // причины).
  const deptParam = isMaterialsView ? null : searchParams.get('dept')
  useEffect(() => {
    if (!deptParam) return
    const picked = deptFromParam(deptParam)
    if (picked) setDepts(prev => (prev.join(',') === picked.join(',') ? prev : picked))
    setSearchParams(prev => { const next = new URLSearchParams(prev); next.delete('dept'); return next }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deptParam])
  const deptsSeenRef = useRef(deptsKey)
  const pruneObjectFilterRef = useRef(false)
  const [deptsSwitching, setDeptsSwitching] = useState(false)
  useEffect(() => {
    if (isMaterialsView) return
    saveDepts(depts)
    if (deptsSeenRef.current === deptsKey) return
    deptsSeenRef.current = deptsKey
    setActiveTab(prev => tabForDepts(prev, depts))
    setStatusFilter(prev => statusesForDepts(prev, depts))
    pruneObjectFilterRef.current = true
    setDeptsSwitching(true)
    setNewDeptDraft(primaryDept)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deptsKey])

  // id тендеров текущего реестра — для счётчиков, которые обновляются после действий.
  const tenderIdsRef = useRef([])

  // ── Онлайн-обновления ─────────────────────────────────────────────────────
  // Над реестром работают несколько инженеров сразу. Правку коллеги подмешиваем
  // в уже загруженную строку (связи objects/ответственные в событии не приходят,
  // поэтому полная замена строки их бы потеряла). Появление и удаление тендеров
  // требует перезапроса — он отложен, чтобы серия правок не дала серию загрузок.
  const { connected: liveTenders } = useRealtimeTable({
    table: 'tenders',
    onUpdate: (newRow, oldRow) => {
      // Тендер перенесли в другой раздел (utils/tenderMove.js): из этого реестра он уходит, в реестр раздела
      // назначения — приходит перезапросом со связями. Старая строка события бывает неполной — судим по новой.
      if (newRow && 'department' in newRow) {
        const belongs = rowInRegistry(newRow, { tenderType, departments: depts })
          && (scopedObjectIds.length === 0 || scopedObjectIds.includes(newRow.object_id))
        const known = tenderIdsRef.current.includes(newRow.id)
        if (known && !belongs) {
          tenderIdsRef.current = tenderIdsRef.current.filter(id => id !== newRow.id)
          setTenders(prev => prev.filter(t => t.id !== newRow.id))
          return
        }
        if (!known && belongs) {
          fetchTenders()
          return
        }
      }
      const patch = changedScalarFields(newRow, oldRow)
      if (Object.keys(patch).length === 0) return
      if ('status' in patch && !isMaterialsView) patch.status = shownMainTenderStatus(patch.status, newRow.department)
      setTenders(prev => {
        const known = prev.some(t => t.id === newRow.id)
        // Тендер мог смениться отделом/типом и «въехать» в этот реестр — тогда
        // нужен полноценный перезапрос со связями, а не точечная правка.
        if (!known) return prev
        return prev.map(t => (t.id === newRow.id ? { ...t, ...patch } : t))
      })
    },
    onStructuralChange: () => { fetchTenders() },
  })

  // Статусы участников (в т.ч. «КП предоставлено» из кабинета подрядчика) —
  // только счётчики, поэтому обновляем их, а не весь реестр. Перечитываем лишь
  // затронутые тендеры и одним запросом на серию событий: правка примечания или
  // порядка участника счётчики не меняет, а чужой реестр не касается вовсе
  // (utils/tenderCountsLive.js — раньше каждое событие перечитывало все тендеры).
  const fetchCountsRef = useRef(null)
  const countsBatcher = useMemo(() => createIdBatcher((ids) => fetchCountsRef.current?.(ids), COUNTS_LIVE_DELAY_MS), [])
  useEffect(() => () => countsBatcher.cancel(), [countsBatcher])
  const queueTenderCounts = (tenderId) => {
    if (tenderId && tenderIdsRef.current.includes(tenderId)) countsBatcher.add(tenderId)
  }
  useRealtimeTable({
    table: 'tender_counterparties',
    // Счётчикам нужны только статус и тендер: примечания и ссылки участников (4 тыс. строк) читать незачем.
    columns: 'id,tender_id,status',
    onUpdate: (newRow, oldRow) => {
      if (!participantChangeAffectsCounts(newRow, oldRow)) return
      queueTenderCounts(newRow.tender_id)
      if (oldRow?.tender_id !== newRow.tender_id) queueTenderCounts(oldRow?.tender_id)
    },
    onInsert: (newRow) => queueTenderCounts(newRow?.tender_id),
    // Удаление: в событии только ключ строки, тендер неизвестен — перечитываем все (с задержкой).
    onStructuralChange: () => { fetchTenderProposalCounts() },
  })

  // Сводка по тендерам: сколько контрагентов участвует и сколько предоставило КП.
  //
  // Читаем участников только тендеров этого реестра, порциями id — параллельно.
  // Три вещи, из-за которых счётчики пропадали у части строк:
  //   • порция в 150 UUID — это ~5,5 КБ в адресе запроса, на границе лимита
  //     строки запроса у прокси. По 60 id адрес втрое короче;
  //   • Promise.all: падение ОДНОЙ порции отправляло в catch весь вызов, и тогда
  //     счётчики не проставлялись вообще ни одному тендеру. Теперь порции
  //     независимы (allSettled), а неудавшиеся честно помечаются;
  //   • .limit(10000) молча обрезал хвост, если участников оказывалось больше.
  //     Читаем постранично.
  //
  // ids — пересчитать только эти тендеры (после смены статуса участника и т.п.).
  const CHUNK_IDS = 60

  const fetchTenderProposalCounts = async (ids = null) => {
    const targetIds = ids || tenderIdsRef.current
    if (!targetIds.length) {
      if (!ids) { setTenderProposalCounts({}); setCountsFailed(0) }
      return
    }
    const chunks = []
    for (let i = 0; i < targetIds.length; i += CHUNK_IDS) chunks.push(targetIds.slice(i, i + CHUNK_IDS))

    const results = await Promise.allSettled(chunks.map(chunk => fetchAllRows((from, to) => db
      .from('tender_counterparties')
      .select('tender_id, status')
      .in('tender_id', chunk)
      .order('id', { ascending: true })
      .range(from, to))))

    // Счётчики заводим только для тендеров из УСПЕШНЫХ порций: иначе тендер из
    // упавшей порции показал бы уверенный «0 участников» вместо «не загрузилось».
    const map = {}
    let failedTenders = 0
    results.forEach((res, i) => {
      if (res.status !== 'fulfilled') {
        failedTenders += chunks[i].length
        console.error('Счётчики КП: порция не загрузилась —', res.reason?.message || res.reason)
        return
      }
      chunks[i].forEach(id => { map[id] = { total: 0, proposalProvided: 0 } })
      for (const row of res.value) {
        const entry = map[row.tender_id]
        if (!entry) continue
        entry.total += 1
        if (row.status === 'proposal_provided') entry.proposalProvided += 1
      }
    })
    setCountsFailed(failedTenders)
    setTenderProposalCounts(prev => (ids ? { ...prev, ...map } : map))
  }
  fetchCountsRef.current = fetchTenderProposalCounts

  // Без таблицы заявок (база не обновлена) — пусто, отметок нет.
  // partial — пересчитать только эти тендеры, остальные оставить как есть.
  const fetchBidRequestCounts = (ids, { partial = false } = {}) => {
    loadPendingRequestCounts(ids)
      .then((counts) => {
        const next = Object.fromEntries(ids.map((id) => [id, counts?.[id] || 0]))
        setBidRequestCounts((prev) => (partial ? { ...prev, ...next } : next))
      })
      .catch((err) => console.error('Заявки подрядчиков с сайта:', err.message))
  }
  // Просьбы о ценах снабжения — по основным тендерам строк «Тендеров на материалы».
  const fetchSupplyRequestCounts = (ids) => {
    loadSupplyRequestCounts(ids)
      .then((counts) => setSupplyRequestCounts(Object.fromEntries(ids.map((id) => [id, counts?.[id] || 0]))))
      .catch((err) => console.error('Просьбы подрядчиков о ценах снабжения:', err.message))
  }
  const fetchSupplyRequestCountsRef = useRef(fetchSupplyRequestCounts)
  fetchSupplyRequestCountsRef.current = fetchSupplyRequestCounts
  // Читаются, когда известен набор основных тендеров реестра (и роль); правка строки (приоритет, ответственный) их не перечитывает.
  const supplyParentKey = useMemo(() => (supplyEngineer
    ? [...new Set(tenders.map((t) => t.parent_tender_id).filter(Boolean))].sort().join(',') : ''), [tenders, supplyEngineer])
  useEffect(() => {
    if (supplyParentKey) fetchSupplyRequestCountsRef.current(supplyParentKey.split(','))
  }, [supplyParentKey])

  // Счётчики галочек направлений: живые тендеры каждого направления (с охватом объектов руководителя). У выбранных —
  // по загруженному списку (deptChipCount), у остальных — этим запросом, после каждой загрузки реестра.
  const [deptCounts, setDeptCounts] = useState({})
  const fetchDeptCounts = async () => {
    try {
      const entries = await Promise.all(DEPARTMENT_KEYS.map(async (key) => {
        const f = deptsQueryFilter([key])
        let q = db.from('tenders').select('id', { count: 'exact', head: true }).eq('tender_type', 'main').is('deleted_at', null)
        q = f.or ? q.or(f.or) : q.in('department', f.in)
        if (scopedObjectIds.length > 0) q = q.in('object_id', scopedObjectIds)
        const { count, error } = await q
        if (error) throw error
        return [key, count ?? 0]
      }))
      setDeptCounts(Object.fromEntries(entries))
    } catch (err) {
      console.error('Счётчики направлений тендеров:', err?.message || err)
    }
  }

  // Загрузки идут по очереди номеров: ответ, пришедший после смены выбора направлений (быстрые щелчки по галочкам), не
  // перезаписывает список новой выборки.
  const fetchSeqRef = useRef(0)
  const fetchTenders = async () => {
    const seq = ++fetchSeqRef.current
    const reqDepts = depts
    try {
      // «Загрузка...» — только при первом открытии (loading изначально true). Перечитывание после сохранения или правки
      // коллеги (онлайн-событие) раньше снова ставило заглушку: страница разбиралась и строилась заново — подвисание,
      // сброс прокрутки и раскрытых строк. Теперь таблица остаётся на месте, пока не придут новые данные.
      // Направление и объекты руководителя фильтрует база, а не браузер: раньше
      // грузились тендеры всех направлений (со всеми встроенными связями), и
      // лишнее отбрасывалось уже после скачивания. Страницы — параллельно, с
      // тай-брейком по id (иначе больше 1000 тендеров молча обрезались бы).
      const data = await fetchAllRowsParallel((from, to, withCount) => {
        let query = db
          .from('tenders')
          .select(TENDER_LIST_SELECT, withCount ? { count: 'exact' } : undefined)
          .eq('tender_type', tenderType)
        // Тендеры на материалы ведутся только по основному строительству —
        // отбор направления и для них (окончательно — isConstructionTender ниже).
        // Реестр основных — выбранные направления (пустое направление — старые записи ОС).
        if (isMaterialsView) {
          query = query.or('department.eq.construction,department.is.null')
        } else {
          const f = deptsQueryFilter(reqDepts)
          query = f.or ? query.or(f.or) : query.in('department', f.in)
        }
        if (scopedObjectIds.length > 0) query = query.in('object_id', scopedObjectIds)
        return query
          .order('start_date', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      })
      if (seq !== fetchSeqRef.current) return
      // Reverse FK tenders!parent_tender_id возвращается массивом (UNIQUE на parent_tender_id нет).
      // Сводим к одному объекту или null, чтобы дальше обращаться как tender.materials_tender.status.
      // Прежняя «Заявка на тендер» у ОС — «Подготовка ВОР» (в базе не переписывалась).
      const normalized = (data || []).map(t => ({
        ...t,
        status: isMaterialsView ? t.status : shownMainTenderStatus(t.status, t.department),
        materials_tender: Array.isArray(t.materials_tender)
          ? (t.materials_tender[0] || null)
          : (t.materials_tender || null)
      }))
      // Основные тендеры разложены по направлениям через tenders.department
      // (миграция 20260820). Раньше направление вычислялось из статуса объекта —
      // так «совместные» и «прочие» не выразить, объекта у них может не быть вовсе.
      // Тендеры на материалы показываем все, без деления по направлениям.
      // Тендеры на материалы — только основное строительство: без дочерних у
      // тендеров гарантийного отдела и «прочего» (isConstructionTender).
      let filteredTenders = isMaterialsView
        ? normalized.filter(isConstructionTender)
        : normalized.filter(tender => tenderInDepts(tender, reqDepts))
      if (scopedObjectIds.length > 0) {
        filteredTenders = filteredTenders.filter(t => scopedObjectIds.includes(t.object_id))
      }

      // task 223b: для тендеров на материалы подгружаем родительский тендер
      // основного строительства (отдельным запросом — self-FK неоднозначен в embed).
      // Порциями: все родители одним .in() (сотни id) не проходили по длине адреса
      // на tender.su10.ru — у тендеров на материалы был свой номер вместо номера основного.
      if (isMaterialsView) {
        const parentIds = [...new Set(filteredTenders.map(t => t.parent_tender_id).filter(Boolean))]
        if (parentIds.length > 0) {
          const parentParts = await Promise.all(chunkList(parentIds).map(chunk => db
            .from('tenders')
            .select('id, public_tender_number, status, work_description, tender_start_date, tender_end_date, objects(name), responsible_contact:contacts!responsible_contact_id(id, full_name)')
            .in('id', chunk)))
          const parentsError = parentParts.find(p => p.error)?.error
          if (parentsError) {
            console.error('Не удалось загрузить родительские тендеры:', parentsError.message)
          } else {
            const parents = parentParts.flatMap(p => p.data || [])
            const parentMap = new Map(parents.map(p => [p.id, p]))
            // task 231: описание работ тендера на материалы всегда взято из
            // основного тендера (взаимосвязь). Если разошлось — тихо приводим
            // к родительскому и в отображении, и в БД (самовосстановление,
            // чинит и старые расхождения без миграции).
            const toSync = []
            filteredTenders = filteredTenders.map(t => {
              const parent = t.parent_tender_id ? (parentMap.get(t.parent_tender_id) || null) : null
              if (parent && (parent.work_description || '') !== (t.work_description || '')) {
                toSync.push({ id: t.id, work_description: parent.work_description })
                return { ...t, parent_tender: parent, work_description: parent.work_description }
              }
              return { ...t, parent_tender: parent }
            })
            if (toSync.length > 0) {
              await Promise.all(toSync.map(async (s) => {
                const { error: upErr } = await db
                  .from('tenders')
                  .update({ work_description: s.work_description })
                  .eq('id', s.id)
                if (upErr) {
                  console.error('Синхронизация описания тендера на материалы не удалась:', s.id, upErr.message)
                }
              }))
            }
          }
        }
      }

      if (seq !== fetchSeqRef.current) return
      setTenders(filteredTenders)
      tenderIdsRef.current = filteredTenders.map(t => t.id)
      // Сменили направления — объекты фильтра, которых в новом списке нет, снимаются.
      if (pruneObjectFilterRef.current) {
        pruneObjectFilterRef.current = false
        const present = new Set(filteredTenders.map(t => t.object_id).filter(Boolean))
        setObjectFilter(prev => (prev.every(id => present.has(id)) ? prev : prev.filter(id => present.has(id))))
      }
      if (!isMaterialsView) fetchDeptCounts()
      fetchVorDocCounts(tenderIdsRef.current)
      if (isMaterialsView) {
        loadSupplyProgress(filteredTenders.map(t => t.parent_tender_id || t.id))
          .then(setSupplyProgress)
          .catch((err) => console.error('Ошибка загрузки прогресса расценки снабжения:', err.message))
      }
      fetchTenderProposalCounts()
      if (!isMaterialsView) fetchBidRequestCounts(tenderIdsRef.current)
    } catch (error) {
      console.error('Ошибка загрузки тендеров:', error.message)
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false)
        setDeptsSwitching(false)
      }
    }
  }

  // task 393/397: счётчики документов тендера одним запросом — для бейджей в колонках
  // «ВОРы и РД» (категория 'vor') и «Тендерный пакет» (категория 'tender_package')
  const fetchVorDocCounts = async (tenderIds) => {
    if (!tenderIds || tenderIds.length === 0) { setVorDocCounts({}); setPackageDocCounts({}); return }
    try {
      // Порциями id, параллельно: сотни UUID одним IN-списком в URL роняют запрос (inChunks.js). В порции —
      // постранично: шлюз отдаёт не больше 1000 строк, и .limit(10000) его не обходит — счётчики занижались бы.
      // Версии одного файла ВОР (миграция 20270307) — один файл, как в окне; база без колонки версий — каждый файл отдельно.
      const read = (cols) => Promise.all(chunkList(tenderIds).map((chunk) => fetchAllRows((from, to) => db
        .from('s3_documents')
        .select(cols)
        .eq('owner_type', 'tender')
        .in('doc_category', [...VOR_RD_CATEGORIES, 'tender_package'])
        .in('owner_id', chunk)
        .order('id', { ascending: true })
        .range(from, to))))
      const parts = await read('id, owner_id, doc_category, version_group_id').catch((err) => {
        if (isMissingVersionColumn(err)) return read('id, owner_id, doc_category')
        throw err
      })
      const pkg = {}
      const vorRows = []
      for (const row of parts.flat()) {
        if (row.doc_category === 'tender_package') pkg[row.owner_id] = (pkg[row.owner_id] || 0) + 1
        else vorRows.push(row)
      }
      setVorDocCounts(countVorRdFiles(vorRows))
      setPackageDocCounts(pkg)
    } catch (err) {
      console.error('Ошибка загрузки счётчиков документов тендера:', err.message)
    }
  }

  // Пересчитать число документов одной категории для одного тендера (после загрузки/удаления)
  const refreshDocCount = async (tenderId, category, setCounts) => {
    try {
      const { count, error } = await db
        .from('s3_documents')
        .select('id', { count: 'exact', head: true })
        .eq('owner_type', 'tender')
        .eq('doc_category', category)
        .eq('owner_id', tenderId)
      if (error) throw error
      setCounts(prev => ({ ...prev, [tenderId]: count || 0 }))
    } catch (err) {
      console.error('Ошибка обновления счётчика документов тендера:', err.message)
    }
  }
  // «ВОРы и РД» — все категории раздела (РД, ВОР, загруженные ранее).
  const refreshVorDocCount = async (tenderId) => {
    try {
      const count = await countVorRdDocs(tenderId)
      setVorDocCounts(prev => ({ ...prev, [tenderId]: count }))
    } catch (err) {
      console.error('Ошибка обновления счётчика ВОРов и РД:', err.message)
    }
  }
  const refreshPackageDocCount = (tenderId) => refreshDocCount(tenderId, 'tender_package', setPackageDocCounts)

  const fetchObjects = async () => {
    try {
      // Объекты всех отделов: форма отбирает их по направлению своего тендера (objectsForDepartment) — в реестре бывают
      // выбраны несколько направлений, а форма из карточки открывает тендер любого направления.
      const { data, error } = await db
        .from('objects')
        .select('*')
        .order('name', { ascending: true })

      if (error) throw error
      setObjects(data || [])
    } catch (error) {
      console.error('Ошибка загрузки объектов:', error.message)
    }
  }

  // Справочник активных контрагентов нужен только окну «Добавить контрагента» —
  // грузим его при первом открытии окна, а не вместе с реестром (тысячи строк).
  const [counterpartiesState, setCounterpartiesState] = useState('idle') // idle | loading | loaded | error
  const fetchCounterparties = async () => {
    setCounterpartiesState('loading')
    try {
      // Постранично: PostgREST молча отдаёт максимум 1000 строк, а активных контрагентов
      // уже больше — без пагинации обрезался хвост сортировки по названию (буква «Ф» и далее).
      // Тай-брейк по id обязателен: имена неуникальны, иначе страницы «плывут».
      // Только поля, которые показывает и ищет окно выбора.
      const rows = await fetchAllRowsParallel((from, to, withCount) => db
        .from('counterparties')
        .select('id, name, work_type, inn', withCount ? { count: 'exact' } : undefined)
        .eq('status', 'active')
        .is('deleted_at', null)   // удалённых не предлагаем к добавлению в тендер
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to))
      setCounterparties(rows)
      setCounterpartiesState('loaded')
    } catch (error) {
      console.error('Ошибка загрузки контрагентов:', error.message)
      setCounterpartiesState('error')
    }
  }

  useEffect(() => {
    if (showAddCounterpartyModal && (counterpartiesState === 'idle' || counterpartiesState === 'error')) {
      fetchCounterparties()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddCounterpartyModal])

  const ROLE_LABELS_MAP = {
    admin: 'Администратор',
    engineer: 'Инженер ОСП',
    economist: 'Экономист ОСП',
    lawyer: 'Юрист ОСП'
  }

  // Справочник сотрудников ведётся ВРУЧНУЮ в «Общая информация → Сотрудники».
  // Раньше сюда подмешивались профили из user_roles, и недостающие автоматически
  // вставлялись в contacts при каждом открытии страницы. Сверка шла по сырому ФИО,
  // поэтому лишний пробел/иной регистр давали новую запись — так копились дубли,
  // а в «Должность» попадал служебный слаг роли ('otiz', 'udorojanie').
  // Связь с пользователями сайта разорвана: список = только таблица contacts.
  const fetchResponsibleContacts = async () => {
    try {
      const { data, error } = await db
        .from('contacts')
        .select('*, departments(name)')
        .order('full_name', { ascending: true })
      if (error) throw error
      setResponsibleContacts(data || [])
    } catch (error) {
      console.error('Ошибка загрузки сотрудников:', error.message)
    }
  }

  const notRequiredLabel = uiWork ? 'Не требуется' : '— Не требуется'

  // «Месторасположение» объекта (Яндекс.Карты) — ссылка, если есть map_link.
  const renderMapLink = (tender) => tender.objects?.map_link && (
    <a
      href={tender.objects.map_link}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      title="Открыть в Яндекс.Картах"
      className="yandex-map-link"
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
        <circle cx="12" cy="10" r="3" />
      </svg>
      <span>Месторасположение</span>
    </a>
  )

  // Счётчик галочки направления: у выбранных — по загруженному списку (совпадает с «Все тендеры»), у остальных — запрос
  // fetchDeptCounts; ещё не загружен — без числа.
  const deptChipCount = (key) => {
    if (depts.includes(key)) return tenders.filter(t => !t.deleted_at && tenderDepartmentKey(t) === key).length
    return deptCounts[key]
  }
  // Переключатель направлений в шапке (как в «Проверке КП»): «Все» — четыре направления сразу; галочки — любые сочетания,
  // последнее выбранное не снимается. У каждого направления свой цвет, «Все» отделён чертой.
  const renderDeptSwitch = () => {
    const allOn = allDeptsSelected(depts)
    const counts = DEPARTMENT_KEYS.map(deptChipCount)
    const total = counts.every(c => typeof c === 'number') ? counts.reduce((a, c) => a + c, 0) : null
    return (
      <div className={`tp-depts${deptsSwitching ? ' is-busy' : ''}`} role="group" aria-label="Направления тендеров">
        <button
          type="button"
          className={`tp-dept-all${allOn ? ' is-on' : ''}`}
          aria-pressed={allOn}
          onClick={() => setDepts([...DEPARTMENT_KEYS])}
          title="Тендеры всех направлений"
        >
          Все
          {total !== null && <span className="tp-dept-chip-count">{total}</span>}
        </button>
        <span className="tp-depts-sep" aria-hidden />
        {TENDER_DEPARTMENTS.map((d, i) => {
          const on = depts.includes(d.key)
          const count = counts[i]
          const only = on && depts.length === 1
          return (
            <label
              key={d.key}
              className={`tp-dept-chip tp-dept-chip--${d.key}${on ? ' is-on' : ''}`}
              data-dept={d.key}
              title={only ? `${d.label} — единственное выбранное направление` : d.label}
            >
              <input
                type="checkbox"
                checked={on}
                onChange={() => setDepts(prev => toggleDept(prev, d.key))}
                aria-label={`${d.label}${typeof count === 'number' ? `: ${count}` : ''}`}
              />
              <span className="tp-dept-chip-box" aria-hidden><IconCheck size={11} /></span>
              <span className="tp-dept-chip-label" aria-hidden>{departmentShort(d.key)}</span>
              {typeof count === 'number' && (
                <span className={`tp-dept-chip-count${count ? '' : ' is-zero'}`} aria-hidden>{count}</span>
              )}
            </label>
          )
        })}
      </div>
    )
  }
  // Направление строки — когда выбрано несколько: метка в столбце «№» (на телефоне — среди отметок карточки).
  const renderDeptBadge = (tender) => {
    if (!multiDept) return null
    const key = tenderDepartmentKey(tender)
    return (
      <span className={`tp-dept-badge tp-dept-badge--${key}`} title={departmentConfig(key).label}>
        {departmentShort(key)}
      </span>
    )
  }

  // Кнопка раскрытия участников и счётчик КП строки реестра.
  const renderExpandToggle = (tender) => (
    <button
      type="button"
      onClick={() => handleToggleTender(tender.id)}
      className={`expand-toggle${expandedTenderId === tender.id ? ' is-expanded' : ''}`}
      title="Показать контрагентов"
      aria-label="Показать контрагентов"
      aria-expanded={expandedTenderId === tender.id}
    >
      <span className="expand-toggle-chevron" aria-hidden>›</span>
    </button>
  )
  // «Перезапуск» (19.11.2026). В столбце «№» — только у нового: «перезапуск № 40» (правка — карандаш, не указан — «+ перезапуск»;
  // у кого правка тендеров, у инженера ОСП она по умолчанию). У прежнего — «заменён № 984», но не в «№»: под статусом (во вкладке
  // «Перезапуск» — в столбце победителя). На телефоне столбцов нет — обе рядом со статусом (part='all').
  const renderRestartMark = (tender, part = 'from') => (isMaterialsView ? null : (
    <TenderRestartMark
      tender={tender}
      index={restartIndex}
      canOpen={canOpenTenderCard}
      part={part}
      onEdit={restartLinkUi && rowIsConstruction(tender) && canEditTenders && activeTab !== 'deleted' ? setRestartFor : null}
    />
  ))

  const renderKpCounter = (tender) => {
    const requests = bidRequestCounts[tender.id] || 0
    const counter = renderKpCounterBase(tender)
    if (!requests) return counter
    return (
      <>
        {counter}
        <span className="kp-counter kp-counter-requests" title={`Заявки подрядчиков с сайта ждут решения: ${requests}. Раскройте строку тендера.`}>
          заявки: {requests}
        </span>
      </>
    )
  }

  // «Просят цены: N» под «Расценка: N из M» строки «Тендеров на материалы» — инженеру ОСП и администратору, когда подрядчики основного
  // тендера просят цены снабжения. Решение — в расценке, столбец «Цены подрядчику» (решение пользователя 25.11.2026: отдельного окна
  // не нужно); ссылка открывает его раскрытым, с выбранным подрядчиком, который просит.
  const renderSupplyAccessButton = (tender) => {
    if (!supplyEngineer || !tender.parent_tender_id) return null
    const asks = supplyRequestCounts[tender.parent_tender_id] || 0
    if (!asks) return null
    return (
      <Link to={`/tenders/materials/${tender.id}/pricing?prices=contractors`} className="tp-supply-access"
        title={`Подрядчики просят цены снабжения: ${asks}. Открыть позиции — в расценке, столбец «Цены подрядчику»`}>
        <span className="tp-supply-access-asks">просят цены: {asks}</span>
      </Link>
    )
  }
  const renderKpCounterBase = (tender) => {
    const c = tenderProposalCounts[tender.id]
    // Три разных состояния, и раньше два последних выглядели
    // одинаково — пустым местом:
    //   нет записи  → счётчик не загрузился;
    //   total === 0 → участников ещё не приглашали;
    //   иначе       → «предоставили/всего».
    if (!c) {
      return (
        <span className="kp-counter kp-counter-unknown" title="Счётчик участников не загрузился. Обновите страницу или проверьте связь">
          — КП
        </span>
      )
    }
    if (c.total === 0) {
      return (
        <span className="kp-counter kp-counter-empty" title="Контрагенты в тендер ещё не добавлены">
          0 участников
        </span>
      )
    }
    const all = c.proposalProvided === c.total
    return (
      <span
        className={`kp-counter ${all ? 'kp-counter-full' : ''}`}
        title={`КП предоставлено: ${c.proposalProvided} из ${c.total} контрагентов`}
      >
        {c.proposalProvided}/{c.total} КП
      </span>
    )
  }

  // Ответственный в ячейке: в рабочем стиле — «Фамилия И. О.» (полное — в
  // подсказке и для диктора), пусто — «Не назначен» обычным текстом.
  const responsibleLabel = (name) => {
    if (!name) return <span className="responsible-empty">{uiWork ? 'Не назначен' : '— не назначен —'}</span>
    return uiWork ? <PersonName full={name} /> : name
  }

  // Найти имя ответственного по tender
  const getResponsibleName = (tender) => {
    if (tender.responsible_contact?.full_name) return tender.responsible_contact.full_name
    return null
  }

  // task 392: «Ответственный по тендеру» назначается только из сотрудников СУ-10 —
  // отдел «ОСП» И должность «Инженер ОСП». Полный responsibleContacts оставляем как есть
  // (он нужен, например, для генерации письма), а в дропдаунах показываем подмножество.
  const OSP_DEPT = 'ОСП'
  const OSP_POSITION = 'Инженер ОСП'
  const eligibleResponsibleContacts = responsibleContacts.filter(
    (c) => c.departments?.name === OSP_DEPT && c.position === OSP_POSITION
  )
  // Опции для конкретного селекта: допустимые + (если назначен «не-ОСП») текущий контакт,
  // чтобы уже выбранное значение не пропадало визуально.
  const getResponsibleOptions = (selectedId) => {
    if (!selectedId || eligibleResponsibleContacts.some((c) => c.id === selectedId)) {
      return eligibleResponsibleContacts
    }
    const current = responsibleContacts.find((c) => c.id === selectedId)
    return current ? [current, ...eligibleResponsibleContacts] : eligibleResponsibleContacts
  }

  const fetchTenderCounterparties = async (tenderId) => {
    setLoadingCounterparties(prev => new Set(prev).add(tenderId))
    try {
      const { data, error } = await db
        .from('tender_counterparties')
        .select(`
          *,
          counterparties(
            id,
            name,
            work_type,
            inn,
            status,
            counterparty_contacts(
              id,
              full_name,
              position,
              phone,
              email
            )
          )
        `)
        .eq('tender_id', tenderId)
        .order('sort_order', { ascending: true })
        .order('invited_at', { ascending: true })

      if (error) throw error
      setTenderCounterparties(prev => ({
        ...prev,
        [tenderId]: data || []
      }))
    } catch (error) {
      console.error('Ошибка загрузки контрагентов тендера:', error.message)
    } finally {
      setLoadingCounterparties(prev => {
        const next = new Set(prev)
        next.delete(tenderId)
        return next
      })
    }
  }

  const handleToggleTender = async (tenderId) => {
    // Незавершённое редактирование примечания сбрасываем: строка скрывается,
    // и висящий черновик только путал бы при повторном раскрытии.
    setNotesEdit(null)
    if (expandedTenderId === tenderId) {
      setExpandedTenderId(null)
    } else {
      setExpandedTenderId(tenderId)
      if (!tenderCounterparties[tenderId]) {
        await fetchTenderCounterparties(tenderId)
      }
    }
  }

  const handleAddCounterpartiesToTender = async () => {
    if (!selectedTenderForCounterparty || selectedCounterpartyIds.length === 0) {
      alert('Выберите хотя бы одного контрагента')
      return
    }

    try {
      // Новые участники встают в конец списка. Без явного sort_order они брали
      // DEFAULT 0 (миграция 20260731), а у существующих после бэкфилла 10, 20, 30…
      // — и свежедобавленные оказывались первыми.
      // Максимум спрашиваем у базы, а не у локального состояния: список участников
      // тендера мог быть ещё ни разу не раскрыт, и в памяти его просто нет.
      const { data: lastRow } = await db
        .from('tender_counterparties')
        .select('sort_order')
        .eq('tender_id', selectedTenderForCounterparty)
        .order('sort_order', { ascending: false })
        .limit(1)
        .maybeSingle()
      const maxOrder = lastRow?.sort_order || 0
      const inserts = selectedCounterpartyIds.map((counterpartyId, i) => ({
        tender_id: selectedTenderForCounterparty,
        counterparty_id: counterpartyId,
        sort_order: maxOrder + (i + 1) * 10,
      }))

      const { error } = await db
        .from('tender_counterparties')
        .insert(inserts)

      if (error) throw error

      for (const counterpartyId of selectedCounterpartyIds) {
        const cp = counterparties.find(c => c.id === counterpartyId)
        const name = cp?.name || null
        await logTenderEvent(selectedTenderForCounterparty, 'participant_added', {
          fieldName: 'participants',
          newValue: { id: counterpartyId, name },
          description: `Добавлен участник: ${name || '—'}`
        })
      }

      await fetchTenderCounterparties(selectedTenderForCounterparty)
      fetchTenderProposalCounts([selectedTenderForCounterparty])
      setShowAddCounterpartyModal(false)
      setSelectedCounterpartyIds([])
      setCounterpartySearchQuery('')
      setCounterpartyWorkTypeFilter('')
    } catch (error) {
      console.error('Ошибка добавления контрагентов:', error.message)
      alert('Ошибка добавления: ' + error.message)
    }
  }

  const handleToggleCounterpartySelection = (counterpartyId) => {
    setSelectedCounterpartyIds(prev => {
      if (prev.includes(counterpartyId)) {
        return prev.filter(id => id !== counterpartyId)
      } else {
        return [...prev, counterpartyId]
      }
    })
  }

  const handleUpdateCounterpartyStatus = async (tenderId, tenderCounterpartyId, newStatus) => {
    const tc = (tenderCounterparties[tenderId] || []).find(x => x.id === tenderCounterpartyId)
    const oldStatus = tc?.status || 'request_sent'
    const cpName = tc?.counterparties?.name || null
    try {
      const { error } = await db
        .from('tender_counterparties')
        .update({ status: newStatus })
        .eq('id', tenderCounterpartyId)

      if (error) throw error

      // Пишем в журнал: отметка «КП предоставлено»/«Отказ» — это результат работы
      // инженера с подрядчиком, и он должен попадать и в историю тендера, и в отчёт
      // «Работа инженеров». Раньше смена статуса нигде не фиксировалась.
      if (oldStatus !== newStatus) {
        logTenderEvent(tenderId, 'participant_status', {
          fieldName: 'participant_status',
          oldValue: { tc_id: tenderCounterpartyId, cp_name: cpName, text: getCounterpartyStatusLabel(oldStatus) },
          newValue: { tc_id: tenderCounterpartyId, cp_name: cpName, text: getCounterpartyStatusLabel(newStatus) },
          description: `Статус участника${cpName ? ` (${cpName})` : ''}: ${getCounterpartyStatusLabel(oldStatus)} → ${getCounterpartyStatusLabel(newStatus)}`,
        })
      }

      // Обновляем локальное состояние
      setTenderCounterparties(prev => ({
        ...prev,
        [tenderId]: prev[tenderId].map(tc =>
          tc.id === tenderCounterpartyId ? { ...tc, status: newStatus } : tc
        )
      }))
      // Перепосчитываем счётчик «КП предоставлено» для этого тендера
      fetchTenderProposalCounts([tenderId])
    } catch (error) {
      console.error('Ошибка обновления статуса:', error.message)
      alert('Ошибка обновления статуса: ' + error.message)
    }
  }

  useEffect(() => {
    if (!isMaterialsView) return
    fetchSupplyEmployees()
      .then((list) => { setSupplyEmployees(list); setSupplyLoadError(null) })
      .catch((err) => setSupplyLoadError(err.message))
  }, [isMaterialsView])

  // Приоритет тендера на материалы: low | medium | high.
  const handleUpdateMaterialsPriority = async (tenderId, value) => {
    const next = value || null
    const tender = tenders.find(t => t.id === tenderId)
    const prev = tender?.materials_priority || null
    if (prev === next) return
    try {
      const { error } = await db.from('tenders').update({ materials_priority: next }).eq('id', tenderId)
      if (error) throw error
      setTenders(list => list.map(t => (t.id === tenderId ? { ...t, materials_priority: next } : t)))
      logTenderEvent(tenderId, 'field_updated', {
        fieldName: 'materials_priority',
        oldValue: MATERIALS_PRIORITY_LABEL[prev] || null,
        newValue: MATERIALS_PRIORITY_LABEL[next] || null,
        description: `Приоритет: ${MATERIALS_PRIORITY_LABEL[prev] || 'не указан'} → ${MATERIALS_PRIORITY_LABEL[next] || 'не указан'}`,
      })
    } catch (err) {
      console.error('Ошибка сохранения приоритета:', err.message)
      alert(isMissingMaterialsColumnError(err) ? SUPPLY_MIGRATION_HINT : 'Ошибка: ' + err.message)
    }
  }

  // Ответственный за тендер на материалы — сотрудник снабжения из реестра.
  const handleUpdateMaterialsResponsible = async (tenderId, userId) => {
    const value = userId || null
    const tender = tenders.find(t => t.id === tenderId)
    const oldName = materialsResponsibleOf(tender).name || null
    const emp = value ? supplyEmployees.find(x => x.user_id === value) : null
    if (value && !emp) { alert('Выберите сотрудника снабжения из списка.'); return }
    const patch = { materials_resp_user_id: value, materials_resp_name: emp?.display_name || null }
    try {
      const { error } = await db.from('tenders').update(patch).eq('id', tenderId)
      if (error) throw error
      setTenders(list => list.map(t => (t.id === tenderId ? { ...t, ...patch } : t)))
      if (oldName !== patch.materials_resp_name) {
        logTenderEvent(tenderId, 'field_updated', {
          fieldName: 'materials_resp_user_id',
          oldValue: oldName,
          newValue: patch.materials_resp_name,
          description: patch.materials_resp_name
            ? `Назначен ответственный снабжения: ${patch.materials_resp_name}`
            : 'Снят ответственный снабжения',
        })
      }
    } catch (err) {
      console.error('Ошибка назначения ответственного снабжения:', err.message)
      alert(isMissingMaterialsColumnError(err) ? SUPPLY_MIGRATION_HINT : 'Ошибка: ' + err.message)
    }
  }

  const handleUpdateMaterialsDeadline = async (tenderId, value) => {
    try {
      const { error } = await db
        .from('tenders')
        .update({ materials_proposal_deadline: value || null })
        .eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t =>
        t.id === tenderId ? { ...t, materials_proposal_deadline: value || null } : t
      ))
    } catch (err) {
      console.error('Ошибка сохранения срока КП на материалы:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // Начало срока предоставления КП на материалы (миграция 20260928). Окончание —
  // прежнее поле materials_proposal_deadline, оно не меняется.
  const handleUpdateMaterialsStart = async (tenderId, value) => {
    try {
      const { error } = await db
        .from('tenders')
        .update({ materials_proposal_start_date: value || null })
        .eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t =>
        t.id === tenderId ? { ...t, materials_proposal_start_date: value || null } : t
      ))
    } catch (err) {
      console.error('Ошибка сохранения начала срока КП на материалы:', err.message)
      const missing = ['42703', 'PGRST204'].includes(err.code) && /materials_proposal_start_date/.test(err.message || '')
      alert(missing
        ? 'Дата «с» недоступна: в базе не применена миграция 20260928_materials_proposal_start_date.'
        : 'Ошибка: ' + err.message)
    }
  }

  // Путь к папке с документами тендера в файловом хранилище (миграция 20260903).
  // Правится прямо в строке: открывать форму тендера ради одной строки неудобно.
  const handleSaveFolderPath = async (tenderId, value) => {
    const next = value.trim() || null
    const prev = tenders.find(t => t.id === tenderId)?.folder_path ?? null
    if ((prev || null) === next) return
    try {
      const { error } = await db
        .from('tenders')
        .update({ folder_path: next })
        .eq('id', tenderId)
      if (error) throw error
      setTenders(prevList => prevList.map(t => (t.id === tenderId ? { ...t, folder_path: next } : t)))
      logTenderEvent(tenderId, 'field_updated', {
        fieldName: 'folder_path',
        oldValue: prev,
        newValue: next,
        description: 'Изменено: Путь к папке',
      })
    } catch (err) {
      console.error('Ошибка сохранения пути к папке:', err.message)
      alert('Не удалось сохранить путь: ' + err.message)
    }
  }

  const handleUpdateCounterpartyNotes = async (tenderId, tenderCounterpartyId, notes, oldNotes = '', cpName = '') => {
    // Примечание только для чтения (руководитель строительства в ОС) — не пишем, даже если поле правки осталось открытым.
    if (!notesFor(tenders.find(t => t.id === tenderId)).editable) return false
    // Текст, вставленный из Word/PDF/1С, приносит служебные символы, которые Postgres
    // отвергает (22P05) — снаружи это выглядело как необъяснимая «ошибка сохранения»
    // у отдельного сотрудника. Чистим до отправки.
    const cleanNotes = sanitizeUserText(notes) || ''
    const cleanOldNotes = sanitizeUserText(oldNotes) || ''
    try {
      // .select() обязателен: без него не отличить успешную запись от «0 строк».
      // При истёкшей сессии запрос уходит как anon, RLS молча отсекает строку и
      // ошибки нет — раньше UI в этом случае рисовал сохранение как успешное.
      const { data, error } = await db
        .from('tender_counterparties')
        .update({ notes: cleanNotes || null })
        .eq('id', tenderCounterpartyId)
        .select('id')

      if (error) {
        console.error('Ошибка сохранения примечания участника:', error)
        alert(isAuthError(error)
          ? SESSION_EXPIRED_MESSAGE
          : 'Не удалось сохранить примечание: ' + describeSupabaseError(error))
        return false
      }

      if (!data || data.length === 0) {
        console.warn('Примечание участника: UPDATE не затронул ни одной строки', { tenderId, tenderCounterpartyId })
        alert('Примечание не сохранено: строка участника недоступна. Обычно это истёкшая сессия или удалённый участник — обновите страницу (F5) и повторите.')
        return false
      }

      setTenderCounterparties(prev => ({
        ...prev,
        [tenderId]: (prev[tenderId] || []).map(tc =>
          tc.id === tenderCounterpartyId ? { ...tc, notes: cleanNotes } : tc
        )
      }))

      // Хронология правок. Привязка к участнику живёт внутри JSONB (tc_id) —
      // отдельная колонка в tender_audit_log не нужна. Ключ именно text, а не name:
      // formatHistoryValue во вкладке «История» тендера разворачивает name и показал
      // бы имя контрагента вместо самого примечания.
      await logTenderEvent(tenderId, 'field_updated', {
        fieldName: 'participant_notes',
        oldValue: { tc_id: tenderCounterpartyId, cp_name: cpName || null, text: cleanOldNotes },
        newValue: { tc_id: tenderCounterpartyId, cp_name: cpName || null, text: cleanNotes },
        description: cpName ? `Примечание участника: ${cpName}` : 'Примечание участника',
      })
      return true
    } catch (err) {
      // Сюда попадают только исключения самого фронта — их нельзя показывать как
      // отказ базы, иначе диагностика уходит не в ту сторону.
      console.error('Непредвиденная ошибка при сохранении примечания участника:', err)
      alert('Непредвиденная ошибка при сохранении примечания: ' + (err?.message || err))
      return false
    }
  }

  // Сохранить правку примечания. Без изменений — просто выходим из режима
  // редактирования, чтобы не плодить пустые записи в истории.
  const handleSaveCounterpartyNotes = async (tenderId, tc) => {
    const draft = notesEdit?.draft ?? ''
    const previous = tc.notes || ''
    if (draft === previous) {
      setNotesEdit(null)
      return
    }
    setSavingNotes(true)
    const ok = await handleUpdateCounterpartyNotes(tenderId, tc.id, draft, previous, tc.counterparties?.name || '')
    setSavingNotes(false)
    if (ok) setNotesEdit(null)
  }

  // Правки примечания тендера. Пишем в тот же формат, что и сохранение через
  // форму тендера (field_name='notes', значения строками) — тогда история одна
  // и на неё же смотрит вкладка «История» в карточке тендера.
  const handleSaveTenderNotes = async (tender) => {
    if (!notesFor(tender).editable) { setTenderNotesEdit(null); return }
    const cleanNotes = sanitizeUserText(tenderNotesEdit?.draft ?? '') || ''
    const cleanPrev = sanitizeUserText(tender.notes || '') || ''
    // Без изменений — просто выходим из режима правки, чтобы не плодить пустые
    // записи в истории.
    if (cleanNotes === cleanPrev) { setTenderNotesEdit(null); return }

    setSavingNotes(true)
    try {
      const { data, error } = await db
        .from('tenders')
        .update({ notes: cleanNotes || null })
        .eq('id', tender.id)
        .select('id')

      if (error) {
        console.error('Ошибка сохранения примечания тендера:', error)
        alert(isAuthError(error)
          ? SESSION_EXPIRED_MESSAGE
          : 'Не удалось сохранить примечание: ' + describeSupabaseError(error))
        return
      }
      if (!data || data.length === 0) {
        console.warn('Примечание тендера: UPDATE не затронул ни одной строки', { tenderId: tender.id })
        alert('Примечание не сохранено: тендер недоступен. Обычно это истёкшая сессия — обновите страницу (F5) и повторите.')
        return
      }

      setTenders(prev => prev.map(t => (t.id === tender.id ? { ...t, notes: cleanNotes } : t)))
      await logTenderEvent(tender.id, 'field_updated', {
        fieldName: 'notes',
        oldValue: cleanPrev || null,
        newValue: cleanNotes || null,
        description: 'Изменено: Примечание',
      })
      setTenderNotesEdit(null)
    } catch (err) {
      console.error('Непредвиденная ошибка при сохранении примечания тендера:', err)
      alert('Непредвиденная ошибка при сохранении примечания: ' + (err?.message || err))
    } finally {
      setSavingNotes(false)
    }
  }

  // Постранично: у активного тендера история может перевалить за 1000 записей
  // (потолок PostgREST). Тай-брейк по id — changed_at не уникален.
  const loadNotesHistory = async (tenderId, fieldName) => {
    const PAGE = 1000
    const rows = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from('tender_audit_log')
        .select('*')
        .eq('tender_id', tenderId)
        .eq('field_name', fieldName)
        .order('changed_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + PAGE - 1)
      if (error) throw error
      if (data?.length) rows.push(...data)
      if (!data || data.length < PAGE) break
    }
    return rows
  }

  // История правок примечания конкретного участника.
  const openNotesHistory = async (tenderId, tc) => {
    setNotesHistoryFor({
      tenderId,
      scope: 'participant',
      tcId: tc.id,
      title: tc.counterparties?.name || 'Участник тендера',
    })
    setNotesHistoryRows([])
    setNotesHistoryLoading(true)
    try {
      const rows = await loadNotesHistory(tenderId, 'participant_notes')
      setNotesHistoryRows(rows.filter(r => r.new_value?.tc_id === tc.id || r.old_value?.tc_id === tc.id))
    } catch (err) {
      console.error('Ошибка загрузки истории примечания:', err.message)
    } finally {
      setNotesHistoryLoading(false)
    }
  }

  // История правок примечания тендера — включая правки, сделанные через форму
  // тендера: они пишутся тем же field_name='notes'.
  const openTenderNotesHistory = async (tender) => {
    setNotesHistoryFor({
      tenderId: tender.id,
      scope: 'tender',
      title: `Тендер № ${tenderNumberOf(tender) ?? "—"} · ${tenderObjectName(tender)}`,
    })
    setNotesHistoryRows([])
    setNotesHistoryLoading(true)
    try {
      setNotesHistoryRows(await loadNotesHistory(tender.id, 'notes'))
    } catch (err) {
      console.error('Ошибка загрузки истории примечания тендера:', err.message)
    } finally {
      setNotesHistoryLoading(false)
    }
  }

  const handleUpdateTenderResponsible = async (tenderId, newContactId) => {
    const value = newContactId || null
    const tender = tenders.find(t => t.id === tenderId)
    const oldName = tender?.responsible_contact?.full_name || null
    const newContact = value ? responsibleContacts.find(c => c.id === value) : null
    const newName = newContact?.full_name || null
    try {
      const { error } = await db
        .from('tenders')
        .update({ responsible_contact_id: value })
        .eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t =>
        t.id === tenderId
          ? { ...t, responsible_contact_id: value, responsible_contact: newContact ? { id: newContact.id, full_name: newContact.full_name } : null }
          : t
      ))
      if (oldName !== newName) {
        logTenderEvent(tenderId, 'field_updated', {
          fieldName: 'responsible_contact_id',
          oldValue: oldName,
          newValue: newName,
          description: newName
            ? (oldName ? `Сменён ответственный по тендеру: ${oldName} → ${newName}` : `Назначен ответственный по тендеру: ${newName}`)
            : `Снят ответственный по тендеру (был: ${oldName})`,
        })
      }
    } catch (err) {
      console.error('Ошибка назначения ответственного:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // Отметка «ТГ» под описанием работ: не опубликовано → опубликовано → не публиковать (utils/tgPublish.js).
  const handleToggleTgPublished = async (tender, next) => {
    const by = userProfile?.full_name || 'Сотрудник'
    const patch = tgPatch(next, by, new Date().toISOString(), tgSkipSupported(tender))
    try {
      const { error } = await db.from('tenders').update(patch).eq('id', tender.id)
      if (error) throw error
      setTenders(prev => prev.map(t => t.id === tender.id ? { ...t, ...patch } : t))
      logTenderEvent(tender.id, 'field_updated', {
        fieldName: 'tg_published',
        description: tgEventDescription(tgState(tender), next),
      })
    } catch (err) {
      console.error('Ошибка отметки публикации в ТГ:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // Отметка «Проверка РД» под тендерным пакетом (миграция 20260917).
  const handleToggleRdChecked = async (tenderId, checked) => {
    const by = userProfile?.full_name || 'Сотрудник'
    const patch = checked
      ? { rd_checked: true, rd_checked_at: new Date().toISOString(), rd_checked_by: by }
      : { rd_checked: false, rd_checked_at: null, rd_checked_by: null }
    try {
      const { error } = await db.from('tenders').update(patch).eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t => t.id === tenderId ? { ...t, ...patch } : t))
      logTenderEvent(tenderId, 'field_updated', {
        fieldName: 'rd_checked',
        description: checked ? 'Отмечена проверка РД' : 'Снята отметка о проверке РД',
      })
    } catch (err) {
      console.error('Ошибка отметки проверки РД:', err.message)
      // 42703 — колонки ещё нет: миграция не применена.
      alert(err.code === '42703' || /rd_checked/.test(err.message || '')
        ? 'Не удалось сохранить отметку: не применена миграция 20260917_add_rd_checked_to_tenders.'
        : 'Ошибка: ' + err.message)
    }
  }

  // Подразделение ВОР (tenders.vor_division) — общее с «ВОРами и РД»: пишем
  // только эту колонку, в журнал — та же запись, что из «ВОРов». Открытые
  // «ВОРы и РД» (свои и коллег) получат правку онлайн-подпиской на tenders.
  const handleChangeVorDivision = async (tenderId, next) => {
    const oldValue = tenders.find(t => t.id === tenderId)?.vor_division || null
    if (oldValue === next) return
    try {
      const { error } = await db.from('tenders').update({ vor_division: next }).eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t => t.id === tenderId ? { ...t, vor_division: next } : t))
      logTenderEvent(tenderId, 'field_updated', vorDivisionLogPayload(oldValue, next))
    } catch (err) {
      console.error('Ошибка изменения подразделения ВОР:', err.message)
      alert(vorDivisionSaveError(err))
    }
  }

  // Отметка «письмо о завершении разослано участникам» (миграция 20260830) —
  // шаг между подведением итогов и завершением тендера.
  const handleToggleCompletionLetter = async (tenderId, sent) => {
    const by = userProfile?.full_name || 'Сотрудник'
    const patch = sent
      ? { completion_letter_sent: true, completion_letter_sent_at: new Date().toISOString(), completion_letter_sent_by: by }
      : { completion_letter_sent: false, completion_letter_sent_at: null, completion_letter_sent_by: null }
    try {
      const { error } = await db.from('tenders').update(patch).eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t => t.id === tenderId ? { ...t, ...patch } : t))
      logTenderEvent(tenderId, 'field_updated', {
        fieldName: 'completion_letter_sent',
        description: sent
          ? 'Отмечена рассылка письма о завершении тендера участникам'
          : 'Снята отметка о рассылке письма о завершении тендера',
      })
    } catch (err) {
      console.error('Ошибка отметки письма о завершении:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // Инлайн-редактирование ссылок (тендерный пакет / сводная КП) прямо из таблицы.
  const TENDER_LINK_FIELDS = {
    tender_package_link: 'Ссылка на тендерный пакет',
    summary_proposal_link: 'Ссылка на сводную КП',
  }
  const handleUpdateTenderLink = async (tenderId, field, currentValue) => {
    const label = TENDER_LINK_FIELDS[field] || 'Ссылка'
    const next = window.prompt(`${label} (Google/Yandex Drive):`, currentValue || '')
    if (next === null) return
    const value = next.trim() || null
    try {
      const { error } = await db
        .from('tenders')
        .update({ [field]: value })
        .eq('id', tenderId)
      if (error) throw error
      setTenders(prev => prev.map(t => t.id === tenderId ? { ...t, [field]: value } : t))
      // Пишем событие в журнал, чтобы изменение было видно в истории тендера.
      logTenderEvent(tenderId, 'field_updated', {
        fieldName: field,
        oldValue: currentValue || null,
        newValue: value,
        description: `Изменено: ${label}`,
      })
    } catch (err) {
      console.error('Ошибка сохранения ссылки:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  // Контакт площадки для письма по тендеру основного строительства — по объекту и
  // подразделению ВОР тендера, читается в момент формирования. Письмо формируется всегда:
  // подразделению без контакта (и тендеру без подразделения) временно ставится руководитель
  // строительства объекта («Общая информация → Объекты»), нет и его — пометка
  // SITE_CONTACT_MISSING, которую инженер заменит сам; в обоих случаях в окне письма —
  // предупреждение. База без миграции 20261030 — как подразделение без контакта.
  // → { text, notice }; text = null — строки о выезде в письме нет (не основное строительство).
  const resolveSiteContact = async (tender) => {
    if (!isConstructionTender(tender)) return { text: null, notice: null }
    const objectName = tenderObjectName(tender, 'объект')
    const division = tender.vor_division || null
    const failures = []
    let own = null
    if (division) {
      try {
        own = (await fetchSiteContact(tender.object_id, division)).contact
      } catch (err) {
        failures.push(`контакт подразделения (${describeSupabaseError(err)})`)
      }
    }
    let managers = []
    if (!own) {
      try {
        managers = (await fetchObjectManagers(tender.object_id)).get(tender.object_id) || []
      } catch (err) {
        failures.push(`руководителя строительства (${describeSupabaseError(err)})`)
      }
    }
    const pick = pickSiteContact(own, managers)
    if (pick.source === 'division') return { text: pick.text, notice: null }
    const why = division
      ? `подразделению «${VOR_DIVISION_LABEL[division] || division}» на объекте «${objectName}» не назначен контакт площадки`
      : 'у тендера не указано подразделение ВОР (плашка под описанием работ)'
    const failed = failures.length ? ` Не удалось получить ${failures.join(' и ')}.` : ''
    let text
    if (pick.source === 'manager') {
      text = `Временное решение: ${why}, поэтому в письме — руководитель строительства объекта. `
        + `Требуется назначить ответственного подразделения.${failed}`
    } else if (failures.length) {
      text = `Контакт площадки не подставлен.${failed} Впишите контакт в письмо вручную вместо «${SITE_CONTACT_MISSING}».`
    } else {
      text = `Контакт площадки не подставлен: ${why}, а в карточке объекта не указан руководитель строительства `
        + `(«Общая информация → Объекты»). Впишите контакт в письмо вручную вместо «${SITE_CONTACT_MISSING}».`
    }
    return {
      text: pick.text,
      notice: { level: pick.source === 'manager' ? 'warn' : 'error', text, objectId: tender.object_id },
    }
  }

  // Открыть модалку с шаблоном письма прямо из строки таблицы (без перехода в редактирование).
  const handleShowLetterForTender = async (tender) => {
    if (!tender.responsible_contact_id) {
      alert('Сначала назначьте ответственного по тендеру — без него нельзя сформировать письмо.')
      return
    }
    const letterDeptKey = tenderDepartmentKey(tender)
    const [site, template] = await Promise.all([resolveSiteContact(tender), currentLetterTemplate(letterDeptKey)])
    const objectName = tenderObjectName(tender, '[Объект не указан]')
    const employee = responsibleContacts.find(c => c.id === tender.responsible_contact_id)
    const letter = generateRequestLetter(tender, objectName, employee, site.text, template)
    setGeneratedLetter(letter)
    setLetterNotice(site.notice)
    setLetterDept(letterDeptKey)
    setShowLetterModal(true)
  }

  const handleCopyEmailsForTender = async (tenderId) => {
    const rows = tenderCounterparties[tenderId] || []
    const emails = []
    rows.forEach(tc => {
      const contacts = tc.counterparties?.counterparty_contacts || []
      contacts.forEach(c => {
        if (c.email && c.email.trim()) emails.push(c.email.trim())
      })
    })
    const unique = Array.from(new Set(emails))
    if (unique.length === 0) {
      alert('У контрагентов нет email-адресов')
      return
    }
    const ok = await copyToClipboard(unique.join('; '))
    if (ok) {
      setCopiedEmailsTenderId(tenderId)
      setTimeout(() => setCopiedEmailsTenderId(prev => prev === tenderId ? null : prev), 2000)
    } else {
      alert('Не удалось скопировать в буфер обмена')
    }
  }

  // task 427: перетаскивание участника внутри списка тендера (общий порядок с
  // карточкой тендера — сохраняется в tender_counterparties.sort_order).
  const handleReorderTc = async (tenderId, draggedId, targetId) => {
    const position = tcDragOver?.position || 'before'
    setDraggedTc(null)
    setTcDragOver(null)
    const list = tenderCounterparties[tenderId] || []
    const pairs = reorderSiblings(list, draggedId, targetId, position)
    if (!pairs) return
    setTenderCounterparties(prev => ({
      ...prev,
      [tenderId]: (prev[tenderId] || [])
        .map(tc => { const p = pairs.find(x => x.id === tc.id); return p ? { ...tc, sort_order: p.sort_order } : tc })
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
    }))
    try {
      await Promise.all(pairs.map(p =>
        db.from('tender_counterparties').update({ sort_order: p.sort_order }).eq('id', p.id)
      ))
    } catch (err) {
      alert('Не удалось сохранить порядок участников: ' + (err.message || err))
      fetchTenderCounterparties(tenderId)
    }
  }

  const handleRemoveCounterpartyFromTender = async (tenderId, tenderCounterpartyId) => {
    if (!window.confirm('Удалить контрагента из тендера?')) return

    try {
      const removed = (tenderCounterparties[tenderId] || []).find(tc => tc.id === tenderCounterpartyId)
      const removedInfo = removed
        ? { id: removed.counterparty_id, name: removed.counterparties?.name || null }
        : null

      const { error} = await db
        .from('tender_counterparties')
        .delete()
        .eq('id', tenderCounterpartyId)

      if (error) throw error

      if (removedInfo) {
        await logTenderEvent(tenderId, 'participant_removed', {
          fieldName: 'participants',
          oldValue: removedInfo,
          description: `Удалён участник: ${removedInfo.name || '—'}`
        })
      }

      await fetchTenderCounterparties(tenderId)
      fetchTenderProposalCounts([tenderId])
    } catch (error) {
      console.error('Ошибка удаления контрагента:', error.message)
      alert('Ошибка удаления: ' + error.message)
    }
  }

  const handleInputChange = (e) => {
    const { name, value } = e.target
    setFormData((prev) => ({ ...prev, [name]: value }))
  }

  // Все объекты реестра — для поля объекта при переносе в другой раздел; один раз за открытие страницы.
  useEffect(() => {
    if (!moveTarget || moveObjects) return undefined
    let alive = true
    setMoveObjectsError('')
    fetchAllRows((from, to) => db
      .from('objects')
      .select('id, name, status')
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to))
      .then((rows) => { if (alive) setMoveObjects(rows) })
      .catch((err) => { if (alive) setMoveObjectsError(describeSupabaseError(err)) })
    return () => { alive = false }
  }, [moveTarget, moveObjects])

  // Смена раздела в форме: перенос при правке (администратор) и поле «Направление» нового тендера. Поле объекта у
  // «прочего» — вписанное название, у остальных — список: переносим выбранное между ними, чтобы объект не терялся при
  // переключении. Подходит ли объект разделу при переносе, проверяет moveProblem при сохранении; у нового тендера объект,
  // который направлению не подходит, снимается, а статус — начальный статус направления.
  const handleMoveDeptChange = (next) => {
    const willCustom = !!departmentConfig(next).allowCustomObject
    const nameOf = (id) => ((moveObjects || []).find(o => o.id === id) || objects.find(o => o.id === id)
      || (editingTender?.object_id === id ? editingTender.objects : null))?.name || ''
    const norm = (v) => (v || '').trim().toLowerCase()
    if (allowCustomObject && !willCustom) {
      // Вписанное название → объект реестра. Не совпало (или объекты ещё грузятся), но это имя прежнего объекта — он и остаётся.
      const keep = !!formData.object_id && norm(nameOf(formData.object_id)) === norm(objectNameInput)
      setFormData((prev) => ({ ...prev, object_id: matchedObjectByName?.id || (keep ? prev.object_id : '') }))
    } else if (!allowCustomObject && willCustom && formData.object_id) {
      const name = nameOf(formData.object_id)
      if (name) setObjectNameInput(name)
    }
    if (editingTender) {
      setDeptDraft(next)
      return
    }
    const fits = new Set(objectsForDepartment(objects, next).map(o => o.id))
    setFormData((prev) => ({
      ...prev,
      status: initialStatusFor(next),
      object_id: prev.object_id && !fits.has(prev.object_id) ? '' : prev.object_id,
    }))
    if (next !== 'construction') { setRestartOn(false); setRestartSourceId('') }
    setNewDeptDraft(next)
  }

  // Ответственный за план затрат в форме нового основного тендера ОС: экономист ОСП объекта подставляется сам.
  // Список экономистов читается при каждом открытии формы — назначения могли смениться.
  const costPlanAutofill = showModal && !editingTender && !materialsParentTender && !isMaterialsView
    && formDeptKey === 'construction'
  useEffect(() => {
    if (!costPlanAutofill) return undefined
    let alive = true
    setCostPlanTouched(false)
    fetchCostPlanEconomists()
      .then(({ rows, supported }) => { if (alive) setCostPlanEconomists(supported ? economistByObject(rows) : null) })
      .catch((err) => {
        // Не загрузилось — поле остаётся ручным, тендер создаётся как обычно.
        console.error('Экономисты ОСП не загрузились:', describeSupabaseError(err))
        if (alive) setCostPlanEconomists(null)
      })
    return () => { alive = false }
  }, [costPlanAutofill])
  useEffect(() => {
    if (!costPlanAutofill) return
    setFormData((prev) => {
      const next = pickCostPlanResponsible({
        objectId: prev.object_id, economists: costPlanEconomists, current: prev.cost_plan_responsible_id, touched: costPlanTouched,
      })
      return next === prev.cost_plan_responsible_id ? prev : { ...prev, cost_plan_responsible_id: next }
    })
  }, [costPlanAutofill, formData.object_id, costPlanEconomists, costPlanTouched])
  const objectEconomistId = costPlanAutofill && formData.object_id ? costPlanEconomists?.get(formData.object_id) || null : null

  // Поля, которые могут содержать UUID — пустую строку конвертируем в null,
  // иначе Postgres падает на невалидном UUID.
  const UUID_FIELDS = new Set([
    'object_id', 'responsible_contact_id', 'cost_plan_responsible_id', 'vor_responsible_id'
  ])
  const normalizeField = (key, value) => {
    if (value === '' || value === undefined) return null
    return value
  }
  const normalizePayload = (data) => {
    const out = {}
    for (const [k, v] of Object.entries(data)) {
      const nv = normalizeField(k, v)
      // UUID — null если пусто
      if (UUID_FIELDS.has(k) && (nv === '' || nv == null)) {
        out[k] = null
      } else {
        out[k] = nv
      }
    }
    return out
  }

  // Направление «прочее»: свободный текст из поля раскладываем в два поля БД.
  // Совпал с объектом реестра — привязываем к нему; иначе сохраняем как текст,
  // и в таблицу objects ничего не добавляется.
  const resolveCustomObject = () => {
    if (!allowCustomObject) return null
    const name = objectNameInput.trim()
    if (!name) return { object_id: null, custom_object_name: null }
    if (matchedObjectByName) return { object_id: matchedObjectByName.id, custom_object_name: null }
    return { object_id: null, custom_object_name: name }
  }

  // Повторное нажатие «Сохранить» / «Добавить», пока идёт запись, не повторяет её: иначе двойной щелчок создавал два
  // тендера, а перенос в ОС — два тендера на материалы.
  const submittingRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      await submitTender()
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const submitTender = async () => {
    // «Завершен», выбранный в форме у тендера ОС, — не запись статуса, а окно завершения: победитель и понятийное соглашение.
    // Остальное из формы сохраняется, статус остаётся прежним, пока окно не завершит тендер.
    const completeInModal = !isMaterialsView && !!editingTender && formData.status === COMPLETED_STATUS
      && completionNeedsConcept(editingTender)
    // «Идет тендерная процедура» у тендера ОС — тоже не запись статуса, а чек-лист запуска (utils/tenderLaunchChecklist.js):
    // остальное из формы сохраняется, статус меняет окно, когда чек-лист закрыт. При переносе в ОС — отказ ниже (moveProblem).
    const launchInModal = !isMaterialsView && !!editingTender && !moveTarget && formData.status === TENDER_PROCEDURE_STATUS
      && launchChecklistRequired(editingTender, TENDER_PROCEDURE_STATUS)
    // Новый тендер — перезапуск прежнего: прежний выбран обязательно. Его статус и ссылка пишутся после создания нового.
    const restartSource = !editingTender && !materialsParentTender && restartOnCreateUi && restartOn
      ? tenders.find(t => t.id === restartSourceId) || null
      : null
    if (!editingTender && !materialsParentTender && restartOnCreateUi && restartOn && !restartSource) {
      alert('Выберите тендер, который перезапускается, или снимите галочку «Перезапуск тендера»')
      return
    }
    // Перенос в другой раздел: объект и статус — по правилам раздела назначения (utils/tenderMove.js).
    if (editingTender && moveTarget) {
      const custom = resolveCustomObject()
      const problem = moveProblem({
        to: moveTarget,
        objectId: custom ? custom.object_id : (formData.object_id || null),
        objects: moveObjects,
        fromStatus: editingTender.status,
        toStatus: formStatusValue,
      })
      if (problem) {
        alert(problem)
        return
      }
    }
    // Записанные поля формы — для окна чек-листа (launchInModal), которое открывается после записи.
    let updatePayloadForLaunch = {}
    try {
      if (editingTender) {
        // Update existing tender — отправляем все поля
        const updatePayload = { ...normalizePayload(formData), ...(resolveCustomObject() || {}) }
        updatePayloadForLaunch = updatePayload
        // Примечание только для чтения — не пишем: иначе форма, открытая раньше, вернула бы прежний текст поверх правки коллеги.
        if (!formNotes.editable) delete updatePayload.notes
        if (completeInModal || launchInModal) updatePayload.status = editingTender.status
        if (moveTarget) {
          updatePayload.department = moveTarget
          updatePayload.status = formStatusValue
          // Вписанное название объекта бывает только у «прочего».
          if (!formDept.allowCustomObject) updatePayload.custom_object_name = null
        }
        // Статус ушёл из «Перезапуска» — ссылка на новый тендер снимается.
        if (editingTender[RESTART_LINK_FIELD] && updatePayload.status !== RESTART_STATUS) updatePayload[RESTART_LINK_FIELD] = null
        const { error } = await db
          .from('tenders')
          .update(updatePayload)
          .eq('id', editingTender.id)

        if (error) throw error

        // Ответственный СТО — отдельным запросом: при непримёненной миграции
        // основная правка тендера сохраняется, а про СТО выводится подсказка.
        if ((editingTender.vor_sto_user_id || '') !== vorStoDraft) {
          const emp = vorStoDraft ? stoEmployees.find(x => x.user_id === vorStoDraft) : null
          const stoPatch = { vor_sto_user_id: vorStoDraft || null, vor_sto_name: emp?.display_name || null }
          const { error: stoError } = await db.from('tenders').update(stoPatch).eq('id', editingTender.id)
          if (stoError) {
            alert(isMissingStoColumnError(stoError) ? STO_MIGRATION_HINT : 'Ответственный СТО не сохранён: ' + stoError.message)
          } else {
            const oldName = vorResponsibleName(editingTender) || null
            await logTenderEvent(editingTender.id, 'field_updated', {
              fieldName: 'vor_sto_user_id',
              oldValue: oldName,
              newValue: stoPatch.vor_sto_name,
              description: stoPatch.vor_sto_name ? `Назначен ответственный СТО: ${stoPatch.vor_sto_name}` : 'Снят ответственный СТО',
            })
          }
        }

        // Логируем изменения каждого поля
        const trackFields = [
          'work_description', 'start_date', 'end_date',
          'vor_start_date', 'vor_end_date', 'tender_start_date', 'tender_end_date',
          'tender_package_link', 'responsible_contact_id', 'object_id',
          'cost_plan_link', 'cost_plan_responsible_id',
          'vor_link', 'vor_responsible_id',
          'summary_proposal_link', 'notes'
        ]
        for (const f of trackFields) {
          // Поле не записывалось (примечание только для чтения) — не изменилось.
          if (!(f in updatePayload)) continue
          const oldV = editingTender[f] ?? null
          const newV = updatePayload[f] ?? null
          if ((oldV || null) !== (newV || null)) {
            await logTenderEvent(editingTender.id, 'field_updated', {
              fieldName: f,
              oldValue: oldV,
              newValue: newV,
              description: `Изменено: ${FIELD_LABELS[f] || f}`
            })
          }
        }
        // Если статус изменился через форму — отдельно
        if (!completeInModal && (editingTender.status || null) !== (updatePayload.status || null)) {
          await logTenderEvent(editingTender.id, 'status_changed', {
            oldValue: editingTender.status || null,
            newValue: updatePayload.status,
            description: `Статус: ${editingTender.status || '—'} → ${updatePayload.status}`
          })
        }
        if (moveTarget) {
          await logTenderEvent(editingTender.id, 'field_updated', {
            fieldName: 'department',
            oldValue: moveFrom,
            newValue: moveTarget,
            description: `Раздел: ${departmentShort(moveFrom)} → ${departmentShort(moveTarget)}`,
          })
        }

        // Дочерний тендер на материалы правится из этой же формы — это отдельная
        // запись в БД, поэтому и отдельный UPDATE. Обе вкладки читают её же, так
        // что синхронизировать ничего не нужно: правка видна сразу в обеих.
        const materialsTender = editingTender.materials_tender
        if (materialsTender?.id) {
          const nextLink = materialsLinkDraft.trim() || null
          const statusChanged = (materialsTender.status || '') !== materialsStatusDraft
          const linkChanged = (materialsTender.materials_proposal_link || null) !== nextLink
          if (statusChanged || linkChanged) {
            const mtPatch = {}
            if (statusChanged) mtPatch.status = materialsStatusDraft
            if (linkChanged) mtPatch.materials_proposal_link = nextLink
            const { error: mtError } = await db
              .from('tenders')
              .update(mtPatch)
              .eq('id', materialsTender.id)
            if (mtError) {
              console.error('Не удалось сохранить тендер на материалы:', mtError.message)
              alert('Тендер сохранён, но изменения по тендеру на материалы не прошли: ' + mtError.message)
            } else {
              // История пишется в журнал самого материального тендера — там же,
              // где её ищут, открыв его карточку.
              if (statusChanged) {
                await logTenderEvent(materialsTender.id, 'status_changed', {
                  oldValue: materialsTender.status || null,
                  newValue: materialsStatusDraft,
                  description: `Статус: ${materialsTender.status || '—'} → ${materialsStatusDraft}`,
                })
              }
              if (linkChanged) {
                await logTenderEvent(materialsTender.id, 'field_updated', {
                  fieldName: 'materials_proposal_link',
                  oldValue: materialsTender.materials_proposal_link || null,
                  newValue: nextLink,
                  description: 'Изменено: Ссылка на КП по материалам',
                })
              }
            }
          }
        }

        // task 223a / 226 / 229: описание работ основного тендера взаимосвязано
        // с дочерним тендером на материалы — синхронизируем при любом изменении.
        const descChanged = (editingTender.work_description || '') !== (updatePayload.work_description || '')
        if (editingTender.tender_type !== 'materials' && descChanged) {
          const newDesc = updatePayload.work_description
          let syncedCount = 0

          // 1) Основной путь: дочерние тендеры на материалы по parent_tender_id.
          const { data: byParent, error: byParentErr } = await db
            .from('tenders')
            .update({ work_description: newDesc })
            .eq('parent_tender_id', editingTender.id)
            .select('id')
          if (byParentErr) {
            console.error('Синхронизация описания (по parent_tender_id) не удалась:', byParentErr.message)
          } else {
            syncedCount += byParent?.length || 0
          }

          // 2) Самовосстановление связи: если по parent_tender_id ничего не нашлось,
          //    подхватываем «осиротевшие» тендеры на материалы того же объекта
          //    (parent_tender_id IS NULL) — обновляем описание и проставляем связь,
          //    чтобы дальше работал быстрый путь.
          //    Не при переносе в другой раздел: подхваченные «сироты» объекта (их может быть несколько) уехали бы
          //    следом за тендером и пропали из «Тендеров на материалы».
          if (syncedCount === 0 && editingTender.object_id && !moveTarget) {
            const { data: adopted, error: adoptErr } = await db
              .from('tenders')
              .update({ work_description: newDesc, parent_tender_id: editingTender.id })
              .eq('object_id', editingTender.object_id)
              .eq('tender_type', 'materials')
              .is('parent_tender_id', null)
              .select('id')
            if (adoptErr) {
              console.error('Синхронизация описания (привязка по объекту) не удалась:', adoptErr.message)
            } else {
              syncedCount += adopted?.length || 0
            }
          }

          if (syncedCount === 0) {
            console.warn('Описание работ изменено, но связанный тендер на материалы не найден ' +
              '(нет тендера на материалы с parent_tender_id этого тендера и нет несвязанного ' +
              'тендера на материалы для объекта).')
          }
        }

        // Перенос: тендер на материалы — следом за основным (после синхронизации описания: она может привязать
        // «осиротевший» тендер на материалы объекта, и тогда переедет он, а не будет создан второй).
        if (moveTarget) {
          let materialsNote = ''
          try {
            const { moved, created } = await moveMaterialsWithParent({ ...editingTender, ...updatePayload }, moveTarget)
            for (const kid of moved) {
              if (tenderDepartmentKey(kid) === moveTarget) continue
              await logTenderEvent(kid.id, 'field_updated', {
                fieldName: 'department',
                oldValue: tenderDepartmentKey(kid),
                newValue: moveTarget,
                description: `Раздел: ${departmentShort(tenderDepartmentKey(kid))} → ${departmentShort(moveTarget)} (вместе с основным тендером)`,
              })
            }
            if (created?.id) {
              await logTenderEvent(created.id, 'created', {
                newValue: { parent_tender_id: editingTender.id, department: moveTarget },
                description: 'Тендер на материалы создан при переносе основного тендера в основное строительство',
              })
              materialsNote = ' Создан тендер на материалы.'
            } else if (moved.length > 0) {
              materialsNote = ' Тендер на материалы перенесён вместе с ним.'
            }
          } catch (mtErr) {
            console.error('Тендер на материалы не перенесён:', describeSupabaseError(mtErr))
            materialsNote = ` Тендер на материалы остался в прежнем разделе: ${describeSupabaseError(mtErr)}.`
          }
          alert(`Тендер № ${editingTender.public_tender_number ?? '—'} перенесён в раздел «${formDept.label}».${materialsNote}`)
        }
      } else {
        // Insert new tender — только минимальный набор для заявки от руководителя строительства.
        // Это страхует от падений, если новые миграции (notes, cost_plan_*, vor_*) ещё не применены.
        // Тип тендера определяется текущим режимом страницы или явным запуском дочернего тендера на материалы.
        const newTenderType = materialsParentTender ? 'materials' : tenderType
        const custom = resolveCustomObject()
        const insertPayload = {
          object_id: custom ? custom.object_id : (formData.object_id || null),
          ...(custom?.custom_object_name ? { custom_object_name: custom.custom_object_name } : {}),
          work_description: formData.work_description,
          status: formData.status || initialStatusFor(formDeptKey),
          // task 270: даты работ необязательны — пустое значение сохраняем как NULL
          start_date: formData.start_date || null,
          end_date: formData.end_date || null,
          tender_type: newTenderType,
          // Направление — поле «Направление» формы; дочерний тендер на материалы наследует направление родителя.
          department: materialsParentTender
            ? (materialsParentTender.department || 'construction')
            : formDeptKey,
        }
        if (materialsParentTender) {
          insertPayload.parent_tender_id = materialsParentTender.id
        }
        if (formData.notes && formNotes.editable) insertPayload.notes = formData.notes
        // Ответственный за план затрат — экономист ОСП объекта (подставлен формой) или выбранный вручную.
        if (costPlanAutofill && formData.cost_plan_responsible_id) {
          insertPayload.cost_plan_responsible_id = formData.cost_plan_responsible_id
        }
        // task 271: даты тендерной процедуры теперь сохраняются и при создании
        // (поля есть в форме создания, но раньше не попадали в insert).
        if (formData.tender_start_date) insertPayload.tender_start_date = formData.tender_start_date
        if (formData.tender_end_date) insertPayload.tender_end_date = formData.tender_end_date

        // Вставка с автоматическим retry: если БД ругается на отсутствующие новые колонки
        // (миграция ещё не применена), отбрасываем эти поля и пробуем снова.
        const insertTenderWithRetry = async (payload) => {
          const attempt = async (p) => await db
            .from('tenders')
            .insert([p])
            .select('id, public_tender_number')
            .single()
          let p = { ...payload }
          let res = await attempt(p)
          // Retry для каждой проблемной колонки (notes, tender_type, parent_tender_id)
          for (let i = 0; i < 4 && res.error; i++) {
            const m = res.error.message || ''
            const match = m.match(/column "?([a-z_]+)"? .* does not exist/i)
              || m.match(/Could not find the '([a-z_]+)' column/i)
            if (match && p[match[1]] !== undefined) {
              const col = match[1]
              const next = { ...p }
              delete next[col]
              p = next
              res = await attempt(p)
              continue
            }
            break
          }
          return { res, finalPayload: p }
        }

        const { res: mainRes, finalPayload: mainFinalPayload } = await insertTenderWithRetry(insertPayload)
        let createdMainId = null
        if (mainRes.error) throw mainRes.error
        if (mainRes.data?.id) {
          createdMainId = mainRes.data.id
          await logTenderEvent(mainRes.data.id, 'created', {
            newValue: mainFinalPayload,
            description: 'Тендер создан'
          })
        }

        // Перезапуск: прежнему — статус «Перезапуск» и ссылка на этот. Не записалось — новый тендер остаётся, ссылку ставят у
        // номера прежнего в реестре (карандаш «заменён № …» / «+ новый тендер»).
        if (createdMainId && restartSource) {
          try {
            await writeRestartLink(restartSource, createdMainId, mainRes.data)
          } catch (restartErr) {
            console.error('Перезапуск не отмечен у прежнего тендера:', restartErr.message)
            alert(`Тендер создан, но у прежнего № ${restartSource.public_tender_number ?? '—'} перезапуск не отмечен: `
              + `${restartErr.message}. Отметьте его в реестре: статус «Перезапуск» у прежнего тендера.`)
          }
        }

        // Автоматически создаём связанный тендер на материалы только для тендеров основного строительства.
        // В гарантийном отделе тендеры на материалы не нужны.
        if (createdMainId && newTenderType === 'main' && insertPayload.department === 'construction') {
          // Если retry основной вставки удалил tender_type / parent_tender_id — миграция не применена,
          // создание дочернего тендера невозможно. Сообщаем пользователю явно.
          if (mainFinalPayload.tender_type === undefined) {
            alert('Тендер создан, но автосоздание тендера на материалы пропущено: миграция 20260515_add_tender_type_and_parent не применена в БД. Примените миграцию и пересоздайте основной тендер.')
          } else {
            try {
              const materialsPayload = {
                object_id: insertPayload.object_id,
                work_description: insertPayload.work_description,
                status: 'Не начат',
                start_date: insertPayload.start_date,
                end_date: insertPayload.end_date,
                tender_type: 'materials',
                parent_tender_id: createdMainId,
                department: insertPayload.department,
              }
              const { res: matRes, finalPayload: matFinalPayload } = await insertTenderWithRetry(materialsPayload)
              if (matRes.error) {
                console.error('Не удалось автоматически создать тендер на материалы:', matRes.error.message)
                alert('Тендер создан, но автосоздание тендера на материалы не удалось: ' + matRes.error.message)
              } else if (matRes.data?.id) {
                await logTenderEvent(matRes.data.id, 'created', {
                  newValue: matFinalPayload,
                  description: 'Тендер на материалы создан автоматически'
                })
              }
            } catch (matErr) {
              console.error('Ошибка автосоздания тендера на материалы:', matErr.message)
              alert('Ошибка автосоздания тендера на материалы: ' + matErr.message)
            }
          }
        }
      }

      setShowModal(false)
      setEditingTender(null)
      setMaterialsParentTender(null)
      setFormData({
        object_id: '',
        work_description: '',
        status: initialStatusFor(primaryDept),
        start_date: '',
        end_date: '',
        tender_package_link: '',
        responsible_contact_id: '',
        cost_plan_link: '',
        cost_plan_responsible_id: '',
        vor_link: '',
        vor_responsible_id: '',
        vor_start_date: '',
        vor_end_date: '',
        tender_start_date: '',
        tender_end_date: '',
        summary_proposal_link: '',
        notes: '',
      })
      setNewDeptDraft(primaryDept)
      fetchTenders()
      if (completeInModal) await handleStatusChange(editingTender.id, COMPLETED_STATUS)
      // Прочие поля уже записаны — окно чек-листа получает тендер с ними и с прежним статусом.
      if (launchInModal) {
        await handleStatusChange(editingTender.id, TENDER_PROCEDURE_STATUS, {
          ...editingTender, ...updatePayloadForLaunch, status: editingTender.status,
        })
      }
    } catch (error) {
      console.error('Ошибка сохранения тендера:', error.message)
      alert('Ошибка: ' + error.message)
    }
  }

  // ── Редактирование из карточки тендера: /tenders/<раздел>?edit=<id> ──
  // Форма со всеми полями живёт здесь; карточка присылает сюда, а после
  // сохранения или отмены возвращаем пользователя обратно в карточку.
  const navigate = useNavigate()
  const editFromCardId = searchParams.get('edit')
  const returnToCardRef = useRef(null)

  useEffect(() => {
    if (!editFromCardId || loading) return
    let alive = true
    ;(async () => {
      let target = tenders.find(t => t.id === editFromCardId)
      if (!target) {
        // Тендера может не быть в списке раздела (удалён, другое направление) —
        // берём его напрямую, форма от этого не зависит.
        const { data, error } = await db.from('tenders').select(TENDER_LIST_SELECT).eq('id', editFromCardId).maybeSingle()
        if (!alive) return
        if (error || !data) {
          alert('Не удалось открыть тендер для редактирования' + (error ? ': ' + error.message : ''))
          navigate(`/tenders/${editFromCardId}`, { replace: true })
          return
        }
        target = {
          ...data,
          materials_tender: Array.isArray(data.materials_tender) ? (data.materials_tender[0] || null) : (data.materials_tender || null),
        }
      }
      returnToCardRef.current = editFromCardId
      // Убираем параметр, чтобы обновление страницы не открывало форму повторно.
      setSearchParams(prev => { const next = new URLSearchParams(prev); next.delete('edit'); return next }, { replace: true })
      handleEditTender(target)
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editFromCardId, loading])

  useEffect(() => {
    // Открыто окно завершения тендера, перезапуска или чек-листа запуска (статус выбрали в этой форме) — в карточку после него.
    if (showModal || tenderForWinnerSelection || restartFor || launchChecklistFor || !returnToCardRef.current) return
    const id = returnToCardRef.current
    returnToCardRef.current = null
    navigate(`/tenders/${id}`)
  }, [showModal, tenderForWinnerSelection, restartFor, launchChecklistFor, navigate])

  const handleEditTender = (tender) => {
    setEditingTender(tender)
    setDeptDraft(tenderDepartmentKey(tender))
    setVorStoDraft(tender.vor_sto_user_id || '')
    if (stoEmployees.length === 0) {
      fetchStoEmployees()
        .then((list) => { setStoEmployees(list); setStoLoadError(null) })
        .catch((err) => setStoLoadError(err.message))
    }
    // Поля тендера на материалы живут в отдельной записи, поэтому и в форме
    // держатся отдельным состоянием, а не полями formData.
    setMaterialsStatusDraft(tender.materials_tender?.status || 'Не начат')
    setMaterialsLinkDraft(tender.materials_tender?.materials_proposal_link || '')
    setFormData({
      object_id: tender.object_id || '',
      work_description: tender.work_description,
      status: tender.status,
      start_date: tender.start_date || '',
      end_date: tender.end_date || '',
      tender_package_link: tender.tender_package_link || '',
      responsible_contact_id: tender.responsible_contact_id || '',
      cost_plan_link: tender.cost_plan_link || '',
      cost_plan_responsible_id: tender.cost_plan_responsible_id || '',
      vor_link: tender.vor_link || '',
      vor_responsible_id: tender.vor_responsible_id || '',
      vor_start_date: tender.vor_start_date || '',
      vor_end_date: tender.vor_end_date || '',
      tender_start_date: tender.tender_start_date || '',
      tender_end_date: tender.tender_end_date || '',
      summary_proposal_link: tender.summary_proposal_link || '',
      notes: tender.notes || '',
    })
    // Поле «прочего»: показываем то, что реально записано — имя объекта из
    // реестра либо вписанное вручную.
    setObjectNameInput(tender.objects?.name || tender.custom_object_name || '')
    setShowModal(true)
  }

  // Мягкое удаление: тендер уходит во вкладку «Удалённые» и может быть восстановлен.
  const handleDeleteTender = async (id, objectName) => {
    if (!isAdmin) {
      alert('Удалять тендеры может только администратор.')
      return
    }
    if (
      window.confirm(`Переместить тендер "${objectName}" в «Удалённые»? Его можно будет восстановить.`)
    ) {
      try {
        const delAt = new Date().toISOString()
        const { error } = await db
          .from('tenders')
          .update({ deleted_at: delAt })
          .eq('id', id)
        if (error) throw error
        // task 267: дочерние тендеры на материалы тоже уходят в «Удалённые»
        const { error: childErr } = await db
          .from('tenders')
          .update({ deleted_at: delAt })
          .eq('parent_tender_id', id)
        if (childErr) console.error('Не удалось удалить связанный тендер на материалы:', childErr.message)
        fetchTenders()
      } catch (error) {
        console.error('Ошибка удаления тендера:', error.message)
        alert('Ошибка удаления: ' + error.message)
      }
    }
  }

  const handleRestoreTender = async (id, objectName) => {
    if (!window.confirm(`Восстановить тендер "${objectName}"?`)) return
    try {
      const { error } = await db
        .from('tenders')
        .update({ deleted_at: null })
        .eq('id', id)
      if (error) throw error
      // task 267: восстанавливаем и связанный тендер на материалы
      const { error: childErr } = await db
        .from('tenders')
        .update({ deleted_at: null })
        .eq('parent_tender_id', id)
      if (childErr) console.error('Не удалось восстановить связанный тендер на материалы:', childErr.message)
      fetchTenders()
    } catch (err) {
      console.error('Ошибка восстановления тендера:', err.message)
      alert('Ошибка восстановления: ' + err.message)
    }
  }

  const handleHardDeleteTender = async (id, objectName) => {
    if (!isAdmin) {
      alert('Удалять тендеры может только администратор.')
      return
    }
    if (!window.confirm(`Удалить тендер "${objectName}" БЕЗВОЗВРАТНО? Это действие нельзя отменить.`)) return
    try {
      const { error } = await db.from('tenders').delete().eq('id', id)
      if (error) throw error
      fetchTenders()
    } catch (err) {
      console.error('Ошибка безвозвратного удаления:', err.message)
      alert('Ошибка: ' + err.message)
    }
  }

  const handleAddNew = () => {
    setEditingTender(null)
    setMaterialsParentTender(null)
    setRestartOn(false)
    setRestartSourceId('')
    setNewDeptDraft(primaryDept)
    setFormData({
      object_id: '',
      work_description: '',
      status: initialStatusFor(primaryDept),
      start_date: '',
      end_date: '',
      tender_package_link: '',
      responsible_contact_id: '',
      cost_plan_link: '',
      cost_plan_responsible_id: '',
      vor_link: '',
      vor_responsible_id: '',
      vor_start_date: '',
      vor_end_date: '',
      tender_start_date: '',
      tender_end_date: '',
      summary_proposal_link: '',
      notes: '',
    })
    setObjectNameInput('')
    setShowModal(true)
  }

  // Открыть форму создания дочернего тендера на материалы для конкретного родительского тендера

  // tenderHint — тендер, которого может не быть в списке раздела (форма, открытая из карточки), с уже записанными полями формы.
  const handleStatusChange = async (tenderId, newStatus, tenderHint = null) => {
    // «Идет тендерная процедура» у тендера ОС — сначала чек-лист: статус пишет окно, когда чек-лист закрыт.
    const current = tenderHint || tenders.find(t => t.id === tenderId) || (editingTender?.id === tenderId ? editingTender : null)
    if (!isMaterialsView && launchChecklistRequired(current, newStatus)) {
      setLaunchChecklistFor(current)
      return
    }
    // Для тендеров на материалы выбор победителя не требуется — статус ставится напрямую.
    // Для основных тендеров при переходе в «Завершен» открываем модал выбора победителя.
    if (!isMaterialsView && newStatus === 'Завершен') {
      // Форма, открытая из карточки, правит и тендер не из списка раздела.
      const tender = tenders.find(t => t.id === tenderId) || (editingTender?.id === tenderId ? editingTender : null)
      setTenderForWinnerSelection(tender)

      // Загружаем контрагентов тендера если еще не загружены
      if (!tenderCounterparties[tenderId]) {
        await fetchTenderCounterparties(tenderId)
      }

      const existingWinners = (tender?.tender_winners || []).map(w => ({
        counterparty_id: w.counterparty_id,
        scope_note: w.scope_note || '',
        name: w.counterparties?.name || null
      }))
      // подстраховка, если миграция tender_winners ещё не применена
      if (existingWinners.length === 0 && tender?.winner_counterparty_id) {
        existingWinners.push({ counterparty_id: tender.winner_counterparty_id, scope_note: '', name: tender.winner?.name || null })
      }
      setSelectedWinners(existingWinners)
      setConceptSignedCount(0)
      setShowWinnerModal(true)
      return
    }

    try {
      await writeTenderStatus(tenders.find(t => t.id === tenderId) || tenderHint || { id: tenderId }, newStatus)
      fetchTenders()
    } catch (error) {
      console.error('Ошибка изменения статуса:', error.message)
      alert('Ошибка изменения статуса: ' + error.message)
    }
  }

  // Запись статуса основного тендера и строки истории. Исключение — статус не записан.
  const writeTenderStatus = async (prev, newStatus) => {
    const oldStatus = prev?.status || null
    // Ушёл из «Перезапуска» — ссылка на новый тендер снимается вместе со статусом.
    const patch = { status: newStatus }
    if (prev?.[RESTART_LINK_FIELD] && newStatus !== RESTART_STATUS) patch[RESTART_LINK_FIELD] = null

    const { error } = await db
      .from('tenders')
      .update(patch)
      .eq('id', prev.id)

    if (error) throw error

    if (oldStatus !== newStatus) {
      await logTenderEvent(prev.id, 'status_changed', {
        oldValue: oldStatus,
        newValue: newStatus,
        description: `Статус: ${oldStatus || '—'} → ${newStatus}`
      })
    }
  }

  // Чек-лист закрыт: сначала запись истории — она и есть «чек-лист закрыт», поэтому с проверкой: не записалась — статус не
  // меняем. Затем статус. Исключение показывает окно, окно остаётся открытым.
  const handleConfirmLaunchChecklist = async (checked) => {
    const target = launchChecklistFor
    if (!target) return
    const entry = launchChecklistLogEntry(checked, { fromStatus: target.status })
    try {
      await insertTenderEvent(target.id, LAUNCH_CHECKLIST_EVENT, entry)
    } catch (err) {
      throw new Error(isAuthError(err) ? SESSION_EXPIRED_MESSAGE : `чек-лист не записан в историю, статус не изменён (${describeSupabaseError(err)})`)
    }
    try {
      await writeTenderStatus(target, TENDER_PROCEDURE_STATUS)
    } catch (err) {
      fetchTenders()
      throw new Error(`чек-лист записан в историю, но статус не сменился (${describeSupabaseError(err)}). Повторите или закройте окно`)
    }
    setLaunchChecklistFor(null)
    fetchTenders()
  }

  // Окно «Перезапуск» у номера нового тендера (restartFor): отмеченным прежним — статус «Перезапуск» и ссылка на него, со снятых —
  // только ссылка. По одному: сбой — исключение с номером прежнего, список перечитывается, и окно (оно берёт уже записанное из
  // списка) при повторе дописывает только остальное.
  const handleSaveRestart = async ({ add, remove }) => {
    const target = restartFor
    if (!target) return
    const step = async (old, next) => {
      try {
        await writeRestartLink(old, next, target)
      } catch (err) {
        throw new Error(`№ ${old.public_tender_number ?? '—'}: ${err.message}`)
      }
    }
    try {
      for (const old of add) await step(old, target.id)
      for (const old of remove) await step(old, null)
    } catch (err) {
      await fetchTenders()
      throw err
    }
    setRestartFor(null)
    fetchTenders()
  }

  // Ссылка прежнего тендера на новый, с записями в журнал прежнего. nextTarget — id нового: прежнему ещё и статус «Перезапуск»;
  // null — снимается только ссылка, статус остаётся. Общая для окна «Перезапуск» и формы нового тендера. targetRow — строка
  // нового, если её ещё нет в списке (только что создан).
  const writeRestartLink = async (tender, nextTarget, targetRow = null) => {
    const prevStatus = tender.status || null
    const prevTarget = tender[RESTART_LINK_FIELD] || null
    const patch = nextTarget ? { status: RESTART_STATUS, [RESTART_LINK_FIELD]: nextTarget } : { [RESTART_LINK_FIELD]: null }
    const { data, error } = await db.from('tenders').update(patch).eq('id', tender.id).select('id')
    if (error) throw new Error(error.message)
    if (!data?.length) throw new Error('тендер не изменён — нет права или он удалён')
    if (nextTarget && prevStatus !== RESTART_STATUS) {
      await logTenderEvent(tender.id, 'status_changed', {
        oldValue: prevStatus,
        newValue: RESTART_STATUS,
        description: `Статус: ${prevStatus || '—'} → ${RESTART_STATUS}`,
      })
    }
    if (prevTarget !== nextTarget) {
      const target = nextTarget
        ? (targetRow?.id === nextTarget ? targetRow : null) || restartIndex.byId.get(nextTarget) || tenders.find(t => t.id === nextTarget)
        : null
      await logTenderEvent(tender.id, 'field_updated', {
        fieldName: RESTART_LINK_FIELD,
        oldValue: prevTarget,
        newValue: nextTarget,
        description: restartLinkDescription(nextTarget ? (target || {}) : null),
      })
    }
  }

  // Форма нового тендера: выбор прежнего тендера, который этот перезапускает. Пустые объект и описание берутся у прежнего —
  // перезапуск обычно того же объекта и тех же работ; заполненное не трогается.
  const pickRestartSource = (id) => {
    setRestartSourceId(id || '')
    const src = id ? tenders.find(t => t.id === id) : null
    if (!src) return
    setFormData(prev => ({
      ...prev,
      object_id: prev.object_id || (src.object_id && objects.some(o => o.id === src.object_id) ? src.object_id : ''),
      work_description: prev.work_description.trim() ? prev.work_description : (src.work_description || ''),
    }))
  }
  const restartSourceOptions = useMemo(() => (showModal && !editingTender && restartOn
    ? restartSourceCandidates(tenders.filter(rowIsConstruction), formData.object_id).map(t => ({
      value: t.id, label: restartSourceLabel(t, tenderObjectName(t, '')),
    }))
    : []), [showModal, editingTender, restartOn, tenders, formData.object_id])

  // task 215: помощники для выбора нескольких победителей
  const isWinnerSelected = (cpId) => selectedWinners.some(w => w.counterparty_id === cpId)
  const toggleWinner = (cpId) => setSelectedWinners(prev =>
    prev.some(w => w.counterparty_id === cpId)
      ? prev.filter(w => w.counterparty_id !== cpId)
      : [...prev, { counterparty_id: cpId, scope_note: '' }]
  )
  const setWinnerScope = (cpId, note) => setSelectedWinners(prev =>
    prev.map(w => w.counterparty_id === cpId ? { ...w, scope_note: note } : w)
  )
  const getWinnerScope = (cpId) => selectedWinners.find(w => w.counterparty_id === cpId)?.scope_note || ''

  const handleConfirmWinner = async () => {
    if (!tenderForWinnerSelection) return

    try {
      if (completionNeedsConcept(tenderForWinnerSelection)) {
        const blockers = completionBlockers({
          winnersCount: selectedWinners.length,
          signedCount: await hasSignedConceptAgreement(tenderForWinnerSelection.id) ? 1 : 0,
        })
        if (blockers.length) {
          alert(`Тендер не завершён: ${blockers.join(', ')}.`)
          return
        }
      }

      const prevStatus = tenderForWinnerSelection.status || null
      // основной победитель (первый выбранный) — для обратной совместимости
      const primaryWinnerId = selectedWinners[0]?.counterparty_id || null

      // Обновляем статус тендера и основного победителя; ссылка «перезапущен тендером» у завершённого не нужна.
      const completePatch = { status: 'Завершен', winner_counterparty_id: primaryWinnerId }
      if (tenderForWinnerSelection[RESTART_LINK_FIELD]) completePatch[RESTART_LINK_FIELD] = null
      const { error: tenderError } = await db
        .from('tenders')
        .update(completePatch)
        .eq('id', tenderForWinnerSelection.id)

      if (tenderError) throw tenderError

      // Пересобираем список победителей в junction-таблице
      const { error: delError } = await db
        .from('tender_winners')
        .delete()
        .eq('tender_id', tenderForWinnerSelection.id)
      if (delError) throw delError

      if (selectedWinners.length > 0) {
        const { error: insError } = await db
          .from('tender_winners')
          .insert(selectedWinners.map(w => ({
            tender_id: tenderForWinnerSelection.id,
            counterparty_id: w.counterparty_id,
            scope_note: w.scope_note?.trim() || null
          })))
        if (insError) throw insError
      }

      // Лог: смена статуса
      if (prevStatus !== 'Завершен') {
        await logTenderEvent(tenderForWinnerSelection.id, 'status_changed', {
          oldValue: prevStatus,
          newValue: 'Завершен',
          description: `Статус: ${prevStatus || '—'} → Завершен`
        })
      }

      // Лог: назначение победителей
      if (selectedWinners.length > 0) {
        const tcList = tenderCounterparties[tenderForWinnerSelection.id] || []
        const nameOf = (cpId) => tcList.find(tc => tc.counterparties?.id === cpId)?.counterparties?.name || null
        const winnerNames = selectedWinners
          .map(w => {
            const nm = nameOf(w.counterparty_id) || w.name || '—'
            return w.scope_note?.trim() ? `${nm} (${w.scope_note.trim()})` : nm
          })
          .join(', ')
        await logTenderEvent(tenderForWinnerSelection.id, 'winner_assigned', {
          oldValue: tenderForWinnerSelection.winner_counterparty_id || null,
          newValue: { winners: selectedWinners },
          description: `Назначены победители: ${winnerNames}`
        })
      }

      // Задача 390: договоры из тендера автоматически НЕ создаются.
      // Договор заводится вручную в разделе «Договоры» с опциональной привязкой к тендеру.

      setShowWinnerModal(false)
      setTenderForWinnerSelection(null)
      setSelectedWinners([])
      fetchTenders()
    } catch (error) {
      console.error('Ошибка завершения тендера:', error.message)
      alert('Ошибка завершения тендера: ' + error.message)
    }
  }

  const formatDate = (dateString) => {
    if (!dateString) return ''
    return new Date(dateString).toLocaleDateString('ru-RU')
  }

  const formatDateRange = (startDate, endDate) => {
    if (!startDate && !endDate) return '—'
    if (!startDate) return formatDate(endDate)
    if (!endDate) return formatDate(startDate)
    const start = new Date(startDate)
    const end = new Date(endDate)
    const sameYear = start.getFullYear() === end.getFullYear()
    const dd = (d) => String(d.getDate()).padStart(2, '0')
    const mm = (d) => String(d.getMonth() + 1).padStart(2, '0')
    if (sameYear) {
      return `${dd(start)}.${mm(start)} — ${dd(end)}.${mm(end)}.${end.getFullYear()}`
    }
    return `${formatDate(startDate)} — ${formatDate(endDate)}`
  }

  const FIELD_LABELS = {
    work_description: 'Описание работ',
    start_date: 'Дата начала работ',
    end_date: 'Дата окончания работ',
    vor_start_date: 'Начало подготовки ВОР',
    vor_end_date: 'Окончание подготовки ВОР',
    tender_start_date: 'Начало тендерной процедуры',
    tender_end_date: 'Окончание тендерной процедуры',
    tender_package_link: 'Ссылка на тендерный пакет',
    responsible_contact_id: 'Ответственный',
    object_id: 'Объект',
    cost_plan_link: 'План затрат',
    cost_plan_responsible_id: 'Ответственный за план затрат',
    vor_link: 'ВОРы и РД',
    vor_responsible_id: 'Ответственный за ВОРы и РД',
    vor_sto_user_id: 'Ответственный СТО',
    summary_proposal_link: 'Сводная КП',
    notes: 'Примечание'
  }

  // Строка истории тендера. Исключение — не записалась (запись чек-листа запуска проверяет это сама).
  const insertTenderEvent = async (tenderId, eventType, payload = {}) => {
    const role = localStorage.getItem('userRole') || null
    // supabase-js не бросает исключение — без проверки { error } провал вставки
    // исчезал бесследно, и история молча переставала писаться.
    const { error } = await db.from('tender_audit_log').insert([{
      tender_id: tenderId,
      event_type: eventType,
      field_name: payload.fieldName || null,
      old_value: sanitizeDeep(payload.oldValue ?? null),
      new_value: sanitizeDeep(payload.newValue ?? null),
      description: sanitizeUserText(payload.description) || null,
      changed_by_role: role,
      changed_by_name: userProfile?.full_name || null
    }])
    if (error) throw error
  }

  const logTenderEvent = async (tenderId, eventType, payload = {}) => {
    if (!tenderId || !eventType) return
    try {
      await insertTenderEvent(tenderId, eventType, payload)
    } catch (err) {
      // Пользователю не показываем: основное изменение уже сохранено, история вторична.
      console.error('Не удалось записать историю тендера:', describeSupabaseError(err), err)
    }
  }

  const formatDateForLetter = (dateString) => {
    if (!dateString) return ''
    const date = new Date(dateString)
    const day = String(date.getDate()).padStart(2, '0')
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const year = date.getFullYear()
    return `${day}.${month}.${year}`
  }

  // siteContactText — контакт площадки (resolveSiteContact); null — строки о выезде в письме нет.
  const generateRequestLetter = (tenderData, objectName, employee, siteContactText = null, template = letterTemplate) => {
    const replacements = {
      '{work_description}': tenderData.work_description || '[Описание работ]',
      '{object_name}': objectName || '[Объект не указан]',
      // Сквозной номер тендера в портале — он же в теме письма и в реестре.
      '{tender_number}': tenderData.public_tender_number != null
        ? String(tenderData.public_tender_number)
        : '[номер не присвоен]',
      '{start_date}': formatDateForLetter(tenderData.start_date),
      '{end_date}': formatDateForLetter(tenderData.end_date),
      '{employee_name}': employee?.full_name || '[ФИО не указано]',
      '{employee_position}': employee?.position || 'Сотрудник отдела сопровождения подрядчиков',
      '{employee_phone}': employee?.phone || '[Телефон не указан]',
      // Почта для вопросов — общий ящик отдела; переменная осталась в старых шаблонах.
      '{employee_email}': TENDER_MAILBOX,
      '{tender_package_link}': tenderData.tender_package_link || '[Ссылка не указана]'
    }

    let result = template
    for (const [key, value] of Object.entries(replacements)) {
      result = result.replaceAll(key, value)
    }
    return fillSiteContact(result, siteContactText)
  }

  // ── Общий шаблон письма ОС ──
  // → текст из базы или null. Не прочитался — остаётся прочитанное раньше (у письма будет хотя бы оно).
  const loadSharedTemplate = async () => {
    try {
      const row = await fetchSharedLetterTemplate()
      sharedTemplateRef.current = row.text
      setSharedTemplate({ state: 'ready', text: row.text, updatedAt: row.updatedAt, error: '' })
    } catch (err) {
      console.warn('Не удалось прочитать общий шаблон письма:', err?.message || err)
      setSharedTemplate(prev => (prev.state === 'ready' ? prev : { ...prev, state: 'error', error: describeSupabaseError(err) }))
    }
    return sharedTemplateRef.current
  }

  useEffect(() => {
    if (sharedTemplateOn) loadSharedTemplate()
  }, [sharedTemplateOn])

  // Шаблон для письма по тендеру направления deptKey. В ОС общий перечитывается при каждом письме: правку администратора
  // коллеги получают без обновления страницы. Общего нет или тендер другого направления — свой из браузера, как раньше.
  const currentLetterTemplate = async (deptKey) => {
    if (isMaterialsView || deptKey !== 'construction') return letterTemplate
    return (await loadSharedTemplate()) || letterTemplate
  }

  const templateView = letterTemplateView({
    shared: sharedTemplateOn,
    sharedText: sharedTemplate.text,
    localText: letterTemplate,
    isAdmin,
  })
  const templateAdmin = templateView.mode === 'shared-admin'
  // Администратор не правит, пока общий шаблон не прочитан: иначе сохранил бы поверх него текст из браузера.
  const templateEditable = templateAdmin
    ? sharedTemplate.state === 'ready' && !templateBusy
    : templateView.mode === 'local' && canEditTenders
  const templateText = templateAdmin && templateDraft != null ? templateDraft : templateView.text
  const templateDirty = templateAdmin && templateDraft != null && templateDraft !== templateView.text

  const flashTemplateSaved = () => {
    setTemplateSaved(true)
    setTimeout(() => setTemplateSaved(false), 2000)
  }

  const saveSharedTemplate = async (raw) => {
    const check = checkLetterTemplate(raw)
    if (check.error) {
      setTemplateError(check.error)
      return
    }
    setTemplateBusy(true)
    setTemplateError('')
    try {
      const row = await saveSharedLetterTemplate(check.value)
      sharedTemplateRef.current = row.text
      setSharedTemplate({ state: 'ready', text: row.text, updatedAt: row.updatedAt, error: '' })
      setTemplateDraft(null)
      flashTemplateSaved()
    } catch (err) {
      setTemplateError(err?.code === '42501'
        ? 'Общий шаблон письма меняет только администратор.'
        : 'Не удалось сохранить шаблон: ' + describeSupabaseError(err))
    } finally {
      setTemplateBusy(false)
    }
  }

  const handleTemplateInput = (value) => {
    setTemplateError('')
    if (templateAdmin) setTemplateDraft(value)
    else setLetterTemplate(value)
  }

  const handleSaveTemplate = () => {
    if (templateAdmin) {
      saveSharedTemplate(templateText)
      return
    }
    localStorage.setItem(LETTER_TEMPLATE_KEY, letterTemplate)
    flashTemplateSaved()
  }

  const handleResetTemplate = () => {
    if (templateAdmin) {
      if (window.confirm('Вернуть шаблон по умолчанию для всех сотрудников?')) saveSharedTemplate(DEFAULT_LETTER_TEMPLATE)
      return
    }
    if (window.confirm('Вернуть шаблон по умолчанию?')) {
      setLetterTemplate(DEFAULT_LETTER_TEMPLATE)
      localStorage.setItem(LETTER_TEMPLATE_KEY, DEFAULT_LETTER_TEMPLATE)
    }
  }

  // ── Ответственный по тендерам: авто-ротация + ручная замена (только админ) ──
  useEffect(() => {
    let alive = true
    ;(async () => {
      const { data } = await db
        .from('app_settings')
        .select('value')
        .eq('key', RESPONSIBLE_OVERRIDE_KEY)
        .maybeSingle()
      if (!alive) return
      setResponsibleOverride(parseDutyOverride(data?.value))
    })()
    return () => { alive = false }
  }, [])

  // Закрытие мини-меню выбора ответственного (клик вне / Escape)
  useEffect(() => {
    if (!respMenuOpen) return
    const onDown = (e) => { if (!e.target.closest('.tender-resp-chip-wrap')) setRespMenuOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setRespMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [respMenuOpen])

  const currentWeek = weekKey(new Date())
  const { name: currentResponsible, overridden: overrideActive } = currentDuty(responsibleOverride)

  const persistResponsibleOverride = async (value) => {
    const { error } = await db
      .from('app_settings')
      .upsert({ key: RESPONSIBLE_OVERRIDE_KEY, value, updated_at: new Date().toISOString() })
    if (error) throw error
  }

  const handleSetResponsible = async (name) => {
    if (!isAdmin) return
    const payload = { week: currentWeek, name }
    try {
      await persistResponsibleOverride(JSON.stringify(payload))
      setResponsibleOverride(payload)
    } catch (err) {
      alert('Не удалось сохранить ответственного: ' + (err.message || err))
    }
  }

  const handleClearResponsible = async () => {
    if (!isAdmin) return
    try {
      await persistResponsibleOverride('')
      setResponsibleOverride(null)
    } catch (err) {
      alert('Не удалось сбросить ответственного: ' + (err.message || err))
    }
  }

  const handleCopyLetter = async () => {
    const ok = await copyToClipboard(generatedLetter)
    if (ok) {
      setLetterCopied(true)
      setTimeout(() => setLetterCopied(false), 2000)
    } else {
      alert('Не удалось скопировать текст')
    }
  }

  useEffect(() => {
    if (!showLetterModal || !letterDpShown) return undefined
    let alive = true
    setLetterDp({ state: 'loading', link: '', busy: false, error: '' })
    fetchTemplateLinks([CONTRACTS_DP_TEMPLATE.linkKey])
      .then((links) => {
        if (alive) setLetterDp({ state: 'ready', link: links.get(CONTRACTS_DP_TEMPLATE.linkKey) || '', busy: false, error: '' })
      })
      .catch((err) => {
        console.error('Ссылка на шаблон ДП не загрузилась:', err?.message)
        if (alive) setLetterDp({ state: 'error', link: '', busy: false, error: '' })
      })
    return () => { alive = false }
  }, [showLetterModal, letterDpShown])

  // Файл — сразу на компьютер (fetch + сохранение из памяти), без перехода по ссылке и без новой вкладки.
  const handleDownloadDp = async () => {
    setLetterDp(prev => ({ ...prev, busy: true, error: '' }))
    let error = ''
    try {
      await downloadLinkFile(letterDp.link, `${CONTRACTS_DP_TEMPLATE.title}.docx`)
    } catch (err) {
      console.error('Шаблон ДП не скачался:', err?.message)
      error = err?.message || 'неизвестная ошибка'
    }
    setLetterDp(prev => ({ ...prev, busy: false, error }))
  }

  let letterDpTitle = 'Скачать шаблон договора подряда (ссылка «Шаблон ДП» в «Документах раздела»)'
  if (letterDp.state === 'loading') letterDpTitle = 'Загружаем ссылку на шаблон ДП…'
  else if (letterDp.state === 'error') letterDpTitle = 'Не удалось загрузить ссылку на шаблон ДП'
  else if (!letterDp.link) letterDpTitle = 'Шаблон ДП ещё не указан — ссылку добавляет администратор: «Документы раздела» → «Материалы» → «Шаблон ДП»'
  else if (!isWebLink(letterDp.link)) letterDpTitle = 'Шаблон ДП указан сетевым путём — браузер его не скачает; путь — в «Документах раздела» → «Материалы»'
  const letterDpReady = letterDp.state === 'ready' && isWebLink(letterDp.link)

  const getStatusBadgeClass = (status) => {
    const statusClasses = {
      'Заявка на тендер': 'status-not-started',
      'Подготовка ВОР': 'status-waiting-vor',
      'Идет тендерная процедура': 'status-in-progress',
      'Подведение итогов': 'status-summarizing',
      'Завершен': 'status-completed',
      'Приостановка тендера': 'status-suspended',
      'Перезапуск': 'status-restarted',
      // Статусы тендеров на материалы
      'Не начат': 'status-not-started',
      'В работе': 'status-in-progress',
      'Завершён': 'status-completed',
      'Не требуется': 'status-suspended',
      'Не нужно': 'status-suspended', // legacy
      // legacy fallbacks (на случай несмигрированных данных)
      'Ожидание ВОР': 'status-waiting-vor',
      'Принято в работу': 'status-completed',
    }
    return statusClasses[status] || 'status-not-started'
  }

  // Фильтрация тендеров по вкладке и объекту
  // useMemo обязателен: компонент перерисовывается на любое состояние (открытие
  // попапа, наведение, ввод в поиск), а фильтрация и сортировка идут по всему
  // реестру. Без мемоизации сотни тендеров пересчитывались на каждый рендер.
  const filteredBeforeDivision = useMemo(() => tenders.filter(tender => {
    // task 212: Фильтр по вкладке — 'all' | <конкретный статус> | 'deleted'
    if (activeTab === 'deleted') {
      if (!tender.deleted_at) return false
    } else if (activeTab === 'all') {
      if (tender.deleted_at) return false
    } else {
      // вкладка конкретного статуса
      if (tender.deleted_at) return false
      if (tender.status !== activeTab) return false
    }
    // Фильтр по объекту (несколько объектов = ИЛИ)
    if (objectFilter.length > 0 && !objectFilter.includes(tender.object_id)) return false
    // Фильтр по ответственному. '__unassigned__' — отдельная опция «Не назначен».
    if (responsibleFilter.length > 0) {
      // В тендерах на материалы ответственный — сотрудник снабжения из реестра
      // (materials_resp_user_id); прежний контакт учитывается, пока не переназначен.
      const key = isMaterialsView && tender.materials_resp_user_id
        ? `supply:${tender.materials_resp_user_id}`
        : tender.responsible_contact_id
      const matches = !key
        ? responsibleFilter.includes('__unassigned__')
        : responsibleFilter.includes(key)
      if (!matches) return false
    }
    // Фильтр по статусу (несколько статусов = ИЛИ)
    if (statusFilter.length > 0 && !statusFilter.includes(tender.status)) return false
    // Фильтр по приоритету — только у тендеров на материалы.
    if (isMaterialsView && priorityFilter.length > 0
      && !priorityFilter.includes(tender.materials_priority || '__none__')) return false
    // Текстовый поиск по № тендера, наименованию объекта, адресу и описанию работ.
    const q = searchQuery.trim().toLowerCase()
    if (q) {
      // «763», «№763», «№ 763», «тендер 763» — поиск по номеру: номер начинается
      // с набранных цифр. Параллельно ищем и по тексту — цифры бывают и в
      // описании («К4 и К5»), и в адресе.
      const numQuery = q.replace(/^(тендер\s*)?№?\s*/, '')
      const shownNumber = tenderNumberOf(tender)
      const byNumber = /^\d+$/.test(numQuery)
        && String(shownNumber ?? '').startsWith(numQuery)
      const haystack = [
        shownNumber != null ? `№${shownNumber} № ${shownNumber}` : '',
        tender.objects?.name,
        tender.custom_object_name,
        tender.objects?.address,
        tender.work_description,
      ].filter(Boolean).join(' ').toLowerCase()
      if (!byNumber && !haystack.includes(q)) return false
    }
    return true
  }), [tenders, activeTab, objectFilter, responsibleFilter, statusFilter, priorityFilter, isMaterialsView, searchQuery])

  // Подразделение ВОР — отдельным шагом: числа в списке фильтра считаются по
  // реестру с остальными фильтрами, но без него самого. Фильтр есть только у
  // основного строительства (divisionUi) — в других реестрах не применяется.
  const divisionFilterOn = divisionUi && divisionFilter.length > 0
  const filteredByTab = useMemo(() => (divisionFilterOn
    ? filteredBeforeDivision.filter(t => divisionFilter.includes(t.vor_division || NO_VOR_DIVISION))
    : filteredBeforeDivision), [filteredBeforeDivision, divisionFilterOn, divisionFilter])
  const divisionCounts = useMemo(() => {
    if (!divisionUi) return null
    const counts = new Map()
    for (const t of filteredBeforeDivision) {
      const key = t.vor_division || NO_VOR_DIVISION
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return counts
  }, [divisionUi, filteredBeforeDivision])

  // Приоритет сортируется по весу, а не по алфавиту: «high» > «medium» > «low».
  // Не указанный уходит в конец при любом направлении (пустое значение).
  const PRIORITY_RANK = { high: 3, medium: 2, low: 1 }

  // Сортировка по выбранному полю
  const sortedTenders = useMemo(() => {
    const statusOrder = Object.fromEntries(currentStatusOptions.map((s, i) => [s, i]))
    return [...filteredByTab].sort((a, b) => {
      let av, bv
      if (sortField === 'status') {
        av = statusOrder[a.status] ?? 999
        bv = statusOrder[b.status] ?? 999
      } else if (sortField === 'materials_priority') {
        av = PRIORITY_RANK[a.materials_priority] || ''
        bv = PRIORITY_RANK[b.materials_priority] || ''
      } else if (sortField === 'public_tender_number') {
        av = tenderNumberOf(a) ?? ''
        bv = tenderNumberOf(b) ?? ''
      } else if (sortField === 'parent_tender_start_date') {
        av = a.parent_tender?.tender_start_date || ''
        bv = b.parent_tender?.tender_start_date || ''
      } else {
        av = a[sortField] || ''
        bv = b[sortField] || ''
      }
      if (av === bv) return 0
      if (av === '' || av === null || av === undefined) return 1
      if (bv === '' || bv === null || bv === undefined) return -1
      return sortOrder === 'asc' ? (av > bv ? 1 : -1) : (av > bv ? -1 : 1)
    })
    // currentStatusOptions — массив-константа направления, пересоздаётся каждый
    // рендер, поэтому в зависимости идёт его длина, а не он сам.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredByTab, sortField, sortOrder, currentStatusOptions.length])

  const toggleSort = (field) => {
    if (sortField === field) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')
    } else {
      setSortField(field)
      // По номеру тендера логичнее восходящая (1, 2, 3...), по датам — нисходящая (свежие сверху).
      setSortOrder(field === 'public_tender_number' ? 'asc' : 'desc')
    }
  }

  const sortIndicator = (field) => {
    if (sortField !== field) return ' ↕'
    return sortOrder === 'asc' ? ' ↑' : ' ↓'
  }

  // task 212: счётчики — «Все» + по каждому статусу + «Удалённые»
  // Счётчики вкладок: один проход по реестру вместо прохода на каждый статус,
  // и только при смене данных, а не на каждый рендер.
  const { allTendersCount, statusCounts } = useMemo(() => {
    const counts = Object.fromEntries(currentStatusOptions.map(s => [s, 0]))
    let live = 0
    for (const t of tenders) {
      if (t.deleted_at) continue
      live += 1
      if (counts[t.status] !== undefined) counts[t.status] += 1
    }
    return { allTendersCount: live, statusCounts: counts }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenders, currentStatusOptions.length])

  // Ранний выход по загрузке — ПОСЛЕ всех хуков: React требует одинакового
  // порядка вызовов на каждом рендере.
  if (loading) {
    return <div className="loading">Загрузка...</div>
  }

  // Порядок статусов для сортировки в выгрузке реестра (та же логика, что в таблице).
  const statusOrder = Object.fromEntries(currentStatusOptions.map((s, i) => [s, i]))
  const deletedTendersCount = tenders.filter(t => t.deleted_at).length

  // task 212: «завершённая» вкладка — когда активен таб статуса, считающегося завершённым
  const isCompletedTab = activeTab !== 'all'
    && activeTab !== 'deleted'
    && activeTab !== 'template'
    && isCompletedStatus(activeTab)

  // Число колонок основной таблицы. Считаем один раз: и строка «нет данных», и
  // раскрытый блок участников должны растягиваться ровно на всю ширину, иначе
  // справа остаётся пустая клетка под «Действиями».
  // «ВОРы и РД» — у основного строительства и у совместных тендеров; «План затрат»
  // и «Тендер на материалы» — только у основного строительства. Столбец есть, когда выбрано такое направление; у строк
  // других направлений в нём «—» (rowHasVorPhase, rowIsConstruction).
  const showVorColumn = !compactView && !isMaterialsView && deptCols.vor
  const showPlanColumn = !compactView && !isMaterialsView && deptCols.construction && !isCompletedTab
  const showMatColumn = !compactView && !isMaterialsView && deptCols.construction
  // Плотный реестр: № и счётчик участников — одна колонка (на одну меньше).
  const mainTableColSpan = (compactView
    ? 9
    : isMaterialsView
      ? 10
      : 10
        + (showVorColumn ? 1 : 0)
        + (showPlanColumn ? 1 : 0)
        + (showMatColumn ? 1 : 0)
  ) - (denseRegistry ? 1 : 0)
  // Ячейка этапа, которого у направления строки нет.
  const noPhaseCell = (what) => (
    <td><span className="ui-empty" title={`${what} — нет у этого направления`}>—</span></td>
  )

  // Проверка просроченности
  const today = new Date().toISOString().split('T')[0]
  const isOverdue = (tender) => tender.tender_end_date && tender.tender_end_date < today && !isCompletedStatus(tender.status)
  // Тендер на материалы просрочен, когда прошёл срок предоставления КП, а тендер
  // ещё не завершён.
  const isMaterialsOverdue = (tender) => !!tender.materials_proposal_deadline
    && tender.materials_proposal_deadline < today && !isCompletedStatus(tender.status)

  // Выгрузка ВСЕГО реестра направления (без удалённых) в текущей сортировке.
  // Шифры РД хранятся отдельной таблицей — подтягиваем их в момент выгрузки.
  const handleExportRegistry = async () => {
    setExportingRegistry(true)
    try {
      const list = [...tenders.filter(t => !t.deleted_at)].sort((a, b) => {
        let av, bv
        if (sortField === 'status') {
          av = statusOrder[a.status] ?? 999
          bv = statusOrder[b.status] ?? 999
        } else if (sortField === 'materials_priority') {
          av = PRIORITY_RANK[a.materials_priority] || ''
          bv = PRIORITY_RANK[b.materials_priority] || ''
        } else if (sortField === 'public_tender_number') {
          av = tenderNumberOf(a) ?? ''
          bv = tenderNumberOf(b) ?? ''
        } else if (sortField === 'parent_tender_start_date') {
          av = a.parent_tender?.tender_start_date || ''
          bv = b.parent_tender?.tender_start_date || ''
        } else {
          av = a[sortField] || ''
          bv = b[sortField] || ''
        }
        if (av === bv) return 0
        if (av === '' || av === null || av === undefined) return 1
        if (bv === '' || bv === null || bv === undefined) return -1
        return sortOrder === 'asc' ? (av > bv ? 1 : -1) : (av > bv ? -1 : 1)
      })
      const rdTenderIds = [...new Set(list.flatMap(t => [t.id, t.parent_tender_id]).filter(Boolean))]
      // В порции — постранично: шлюз отдаёт не больше 1000 строк, .limit(10000) его не обходит.
      const parts = await Promise.all(chunkList(rdTenderIds).map((chunk) => fetchAllRows((from, to) => db
        .from('tender_rd_codes')
        .select('tender_id, code, title, sort_order')
        .in('tender_id', chunk)
        .order('id', { ascending: true })
        .range(from, to))))
      const rdCodesByTender = new Map()
      for (const code of parts.flat()) {
        if (!rdCodesByTender.has(code.tender_id)) rdCodesByTender.set(code.tender_id, [])
        rdCodesByTender.get(code.tender_id).push(code)
      }
      // Примечания — по направлению строки (руководителю строительства — только у ОС): скрытые — пустые ячейки.
      const exportList = isMaterialsView ? list : list.map(t => (notesFor(t).visible ? t : { ...t, notes: '' }))
      const exportHideNotes = isMaterialsView ? matHideNotes : !depts.some(k => notesFor({ department: k }).visible)
      const { headers, rows } = buildTendersRegistryRows(exportList, {
        rdCodesByTender,
        proposalCounts: tenderProposalCounts,
        docCounts: { vor: vorDocCounts, package: packageDocCounts },
        supplyProgress,
        options: {
          isMaterialsView,
          withConstructionPhases: deptCols.construction,
          withVorPhase: !deptCols.construction && deptCols.vor,
          hideNotes: exportHideNotes,
          // Несколько направлений — столбец «Направление»; этапы, которых у направления строки нет, пустые.
          withDepartment: multiDept,
          rowPhases: (t) => ({ construction: rowIsConstruction(t), vor: rowHasVorPhase(t) }),
        },
      })
      const bytes = await buildTendersRegistryWorkbook({ headers, rows })
      const fileTitle = pageTitle.replace(/[\\/:*?"<>|]+/g, ' ').trim()
      saveAs(
        new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `Реестр — ${fileTitle} — ${new Date().toLocaleDateString('ru-RU')}.xlsx`,
      )
    } catch (err) {
      console.error('Ошибка выгрузки реестра тендеров:', err)
      alert(err?.code === '42P01'
        ? 'Не найдена таблица шифров РД: примените миграцию 20260901_tender_rd_codes.'
        : 'Не удалось выгрузить реестр: ' + (err?.message || err))
    } finally {
      setExportingRegistry(false)
    }
  }

  // Уникальные объекты из тендеров для фильтра
  const tenderObjectIds = [...new Set(tenders.map(t => t.object_id).filter(Boolean))]
  const tenderObjects = objects.filter(o => tenderObjectIds.includes(o.id))

  // Строка реестра тендеров на материалы. Больше VIRTUAL_MATERIALS_FROM строк (на проде их 360+) — в таблице
  // только видимые строки (VirtualTableBody по положению на экране): 74 элемента и 5 значков в каждой строке
  // давали 27 тыс. элементов, открытие — секунды отрисовки, прокрутка — подвисания на перерисовке. На телефоне —
  // все строки, как раньше (там строки-карточки и своя вёрстка).
  const virtualMaterials = isMaterialsView && sortedTenders.length > VIRTUAL_MATERIALS_FROM && !isPhoneWidth()
  // Строки, уже построенные в этой отрисовке страницы: при прокрутке окно сдвигается без перерисовки страницы,
  // и React пропускает строки с тем же элементом — строятся только новые, а не все видимые заново.
  const materialsRowCache = new Map()
  const cachedMaterialsRow = (tender) => {
    let row = materialsRowCache.get(tender.id)
    if (!row) {
      row = renderMaterialsRow(tender)
      materialsRowCache.set(tender.id, row)
    }
    return row
  }
  const renderMaterialsRow = (tender) => (
    <tr
      key={tender.id}
      className={[
        isOverdue(tender) || isMaterialsOverdue(tender) ? 'overdue-row' : '',
        tender.materials_priority === 'high' ? 'mat-prio-high-row' : '',
      ].filter(Boolean).join(' ')}
    >
      <td className="tp-num">
        {tenderNumberOf(tender) ?? '—'}
      </td>
      <td>
        {tenderObjectName(tender, '—')}
      </td>
      <td>
        {/* Описание — из основного тендера; переход — в него.
            До трёх строк, длиннее — «Показать полностью». */}
        <ClampText
          text={tender.work_description}
          wrap={tender.parent_tender_id && canOpenTenderCard ? (body) => (
            <Link
              to={`/tenders/${tender.parent_tender_id}`}
              className="row-link primary ui-title-link tp-desc-link"
              title="Открыть тендер основного строительства (Ctrl+клик или средняя кнопка — в новой вкладке)"
            >
              {body}
            </Link>
          ) : undefined}
        />
        {/* Расценка материалов ВОР снабжением — второй строкой, без отдельной колонки:
            описанию и так остаётся ≈ 15rem на 1920. */}
        <SupplyPricingLink tender={tender} progress={supplyProgress.get(tender.parent_tender_id || tender.id)} />
        {renderSupplyAccessButton(tender)}
      </td>
      {/* Приоритет: низкий / средний / высокий. Высокий подсвечивается
          и чипом, и полосой слева у всей строки. */}
      <td>
        <FilterDropdown
          className={`mat-prio-fdrop prio-${tender.materials_priority || 'none'}`}
          label=""
          allLabel="Не указан"
          value={tender.materials_priority || ''}
          onChange={(v) => handleUpdateMaterialsPriority(tender.id, v)}
          disabled={!canEditTenders}
          options={[{ value: '', label: 'Не указан' }, ...MATERIALS_PRIORITY_OPTIONS]}
          formatTrigger={() => (
            tender.materials_priority
              ? <span className={`mat-prio-chip prio-${tender.materials_priority}`}>{MATERIALS_PRIORITY_LABEL[tender.materials_priority]}</span>
              : <span className="mat-muted">Не указан</span>
          )}
          renderOption={(o) => (
            o.value
              ? <span className={`mat-prio-chip prio-${o.value}`}>{o.label}</span>
              : <span className="mat-muted">Не указан</span>
          )}
        />
      </td>
      {/* Ответственный — только сотрудник снабжения из реестра. */}
      <td>
        {(() => {
          const resp = materialsResponsibleOf(tender)
          return (
            <>
              <FilterDropdown
                className="mat-resp-fdrop"
                label="" searchable
                searchPlaceholder="Поиск сотрудника снабжения…"
                allLabel="Не назначен"
                value={tender.materials_resp_user_id || ''}
                onChange={(v) => handleUpdateMaterialsResponsible(tender.id, v)}
                disabled={!canEditTenders}
                options={[
                  { value: '', label: 'Не назначен' },
                  ...supplyEmployees.map(emp => ({ value: emp.user_id, label: emp.display_name })),
                ]}
                // В ячейке — «Фамилия И. О.» обычным текстом, в списке
                // выбора — полное ФИО с инициалами-кружком.
                formatTrigger={() => (
                  resp.name
                    ? <PersonName full={resp.name} className="mat-person-name" />
                    : <span className="mat-muted">Не назначен</span>
                )}
                renderOption={(o) => (
                  o.value
                    ? <span className="mat-person">
                        <span className="mat-avatar" aria-hidden>{personInitials(o.label)}</span>
                        <span className="mat-person-name">{o.label}</span>
                      </span>
                    : <span className="mat-muted">Не назначен</span>
                )}
              />
              {supplyLoadError && canEditTenders && (
                <div className="mat-note is-warn">{supplyLoadError}</div>
              )}
              {resp.name && !resp.fromRegistry && (
                <div className="mat-note" title="Назначен до перехода на выбор из сотрудников снабжения — переназначьте">
                  не из реестра снабжения
                </div>
              )}
            </>
          )
        })()}
      </td>
      {/* Ответственный по основному тендеру (основное строительство). */}
      <td className="mat-main-resp">
        {tender.parent_tender?.responsible_contact?.full_name
          ? <PersonName full={tender.parent_tender.responsible_contact.full_name} />
          : <span className="mat-muted">Не назначен</span>}
      </td>
      {/* Сроки тендерных процедур — из основного тендера (основное строительство).
          Здесь только просмотр: меняются исключительно в основном тендере. */}
      <td className="mat-proc-dates" title="Срок из тендера основного строительства — меняется там">
        <DateRangeCell
          start={tender.parent_tender?.tender_start_date}
          end={tender.parent_tender?.tender_end_date}
          disabled
          overdue={!!tender.parent_tender?.tender_end_date
            && tender.parent_tender.tender_end_date < today
            && !isCompletedStatus(tender.status)}
          showCountdown={!isCompletedStatus(tender.status)}
          onChange={() => {}}
        />
      </td>
      <td className={isMaterialsOverdue(tender) ? 'mat-deadline-overdue' : undefined}>
        {/* Период «с … по …»: «по» — прежний срок (materials_proposal_deadline),
            по нему считаются просрочка и сортировка; «с» — новое поле. */}
        <DateRangeCell
          start={tender.materials_proposal_start_date}
          end={tender.materials_proposal_deadline}
          disabled={!canEditTenders}
          overdue={isMaterialsOverdue(tender)}
          showCountdown={!isCompletedStatus(tender.status)}
          onChange={(field, value) => (field === 'start'
            ? handleUpdateMaterialsStart(tender.id, value)
            : handleUpdateMaterialsDeadline(tender.id, value))}
        />
      </td>
      <td>
        {isCompletedTab || !canEditTenders ? (
          <span className={`status-badge tp-status-badge ${getStatusBadgeClass(tender.status)}`}>
            {tender.status}
          </span>
        ) : (
          <StatusDropdown
            value={tender.status}
            options={materialsStatusOptions}
            onChange={(next) => handleStatusChange(tender.id, next)}
            getBadgeClass={getStatusBadgeClass}
            ariaLabel="Статус тендера"
          />
        )}
      </td>
      {!matHideNotes && (
        <td className="mat-notes-cell">
          {tenderNotesEdit?.tenderId === tender.id ? (
            <div className="tc-notes-edit">
              <textarea
                className="tc-notes-textarea"
                autoFocus
                value={tenderNotesEdit.draft}
                onChange={(e) => {
                  const value = e.target.value
                  setTenderNotesEdit(prev => (prev && prev.tenderId === tender.id ? { ...prev, draft: value } : prev))
                }}
                onKeyDown={(e) => { if (e.key === 'Escape') setTenderNotesEdit(null) }}
                placeholder="Примечание по тендеру…"
                rows={3}
              />
              <div className="tc-notes-actions">
                <button
                  type="button"
                  className="tc-notes-btn tc-notes-btn-save"
                  onClick={() => handleSaveTenderNotes(tender)}
                  disabled={savingNotes}
                >
                  {savingNotes ? 'Сохранение…' : 'Сохранить'}
                </button>
                <button
                  type="button"
                  className="tc-notes-btn tc-notes-btn-cancel"
                  onClick={() => setTenderNotesEdit(null)}
                  disabled={savingNotes}
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : (
            <div className="mat-notes-view">
              {tender.notes
                ? <span className="mat-notes-text"><ClampText text={tender.notes} /></span>
                : <span className="mat-muted">—</span>}
              <span className="mat-notes-tools">
                {matCanEditNotes && (
                  <button
                    type="button"
                    className="tc-notes-icon"
                    onClick={() => setTenderNotesEdit({ tenderId: tender.id, draft: tender.notes || '' })}
                    title={tender.notes ? 'Редактировать примечание' : 'Добавить примечание'}
                    aria-label="Редактировать примечание"
                  >
                    <PencilIcon />
                  </button>
                )}
                {tender.notes && (
                  <button
                    type="button"
                    className="tc-notes-icon"
                    onClick={() => openTenderNotesHistory(tender)}
                    title="История изменений примечания"
                    aria-label="История изменений примечания"
                  >
                    <HistoryIcon />
                  </button>
                )}
              </span>
            </div>
          )}
        </td>
      )}
      <td className="actions-cell">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', justifyContent: 'center' }}>
          {/* task 246 (исправление): в тендер на материалы нельзя «заходить внутрь» —
              кнопка открытия его собственной карточки убрана */}
          {activeTab === 'deleted' ? (
            <>
              {canEditTenders && (
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => handleRestoreTender(tender.id, tenderObjectName(tender, 'тендер'))}
                  title="Восстановить"
                  aria-label="Восстановить тендер"
                >
                  <IconRestore />
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  className="btn-icon btn-delete"
                  onClick={() => handleHardDeleteTender(tender.id, tenderObjectName(tender, 'тендер'))}
                  title="Удалить безвозвратно (только для администратора)"
                  aria-label="Удалить тендер безвозвратно"
                >
                  <IconTrash />
                </button>
              )}
            </>
          ) : (
            isAdmin && (
              <button
                type="button"
                className="btn-icon btn-delete"
                onClick={() => handleDeleteTender(tender.id, tenderObjectName(tender, 'тендер'))}
                title="Переместить в Корзину (только для администратора)"
                aria-label="Переместить тендер в корзину"
              >
                <IconTrash />
              </button>
            )
          )}
        </div>
      </td>
    </tr>
  )

  // Строка реестра основного строительства (и раскрытые участники под ней — строка vt-part, одна запись окна строк).
  // Больше VIRTUAL_MAIN_FROM тендеров — в таблице только видимые строки (VirtualTableBody по положению на экране), как у
  // тендеров на материалы: 700 тендеров рисовались целиком — 68 тыс. элементов, открытие 4 с, «Сбросить все» и сортировка —
  // по 1,6 с подвисания (замер на стенде 24.11.2026). Телефон — свой список (tp-mlist).
  const virtualMain = sortedTenders.length > VIRTUAL_MAIN_FROM
  const mainRowCache = new Map()
  const cachedMainRow = (tender) => {
    let row = mainRowCache.get(tender.id)
    if (!row) {
      row = renderMainRow(tender)
      mainRowCache.set(tender.id, row)
    }
    return row
  }
  const renderMainRow = (tender) => (
            <React.Fragment key={tender.id}>
              <tr className={isOverdue(tender) ? 'overdue-row' : ''}>
                {/* Плотный реестр: № и кнопка раскрытия — сверху, счётчик
                    участников и КП — под ними, в одной узкой колонке. Иначе —
                    как было, двумя колонками. Номер не переносится (nowrap). */}
                {denseRegistry ? (
                  <td className="tp-num tp-num-merged">
                    <div className="tp-num-top">
                      <span className="tp-num-value">{tender.public_tender_number ?? '—'}</span>
                      {renderExpandToggle(tender)}
                    </div>
                    {renderRestartMark(tender)}
                    {renderKpCounter(tender)}
                    {renderDeptBadge(tender)}
                  </td>
                ) : (
                  <>
                    <td className="tp-num">
                      {tender.public_tender_number ?? '—'}
                      {renderRestartMark(tender)}
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0.25rem' }}>
                        {renderExpandToggle(tender)}
                        {renderKpCounter(tender)}
                      </div>
                    </td>
                  </>
                )}
                <td>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.125rem' }}>
                    {tender.object_id ? (
                      <Link
                        to={`/general/objects/${tender.object_id}`}
                        className="row-link primary"
                        title="Открыть карточку объекта (Ctrl+клик или средняя кнопка — в новой вкладке)"
                      >
                        {tender.objects?.name || '-'}
                      </Link>
                    ) : (
                      /* Без привязки к реестру: показываем вписанное вручную
                         наименование («прочее»), карточки объекта у него нет. */
                      <span className="row-link primary" style={{ cursor: 'default' }}>{tenderObjectName(tender, '-')}</span>
                    )}
                    {denseRegistry ? (
                      /* Плотный реестр: адрес свёрнут под кнопкой «Показать адрес»
                         (состояние — по id тендера, до перезагрузки страницы).
                         Кнопка — отдельно от ссылки на объект; свёрнутый блок —
                         hidden: не занимает места и не попадает в обход Tab. */
                      tender.objects?.address ? (
                        <>
                          <button
                            type="button"
                            className={`tp-addr-toggle${openAddressIds.has(tender.id) ? ' is-open' : ''}`}
                            aria-expanded={openAddressIds.has(tender.id)}
                            aria-controls={`tp-addr-${tender.id}`}
                            onClick={() => toggleAddress(tender.id)}
                          >
                            <IconChevronDown size={12} />
                            {openAddressIds.has(tender.id) ? 'Скрыть адрес' : 'Показать адрес'}
                          </button>
                          <div id={`tp-addr-${tender.id}`} className="tp-addr-block" hidden={!openAddressIds.has(tender.id)}>
                            <div className="tp-obj-address">{tender.objects.address}</div>
                            {renderMapLink(tender)}
                          </div>
                        </>
                      ) : (
                        <>
                          {tender.object_id && <span className="tp-addr-none">Адрес не указан</span>}
                          {renderMapLink(tender)}
                        </>
                      )
                    ) : (
                      <>
                        {tender.objects?.address && (
                          <div className="tp-obj-address">
                            {tender.objects.address}
                          </div>
                        )}
                        {renderMapLink(tender)}
                      </>
                    )}
                  </div>
                </td>
                <td className="tender-desc-cell">
                  {/* До трёх строк; длиннее — «Показать полностью» под текстом.
                      Переход в тендер — по самому тексту, раскрытие — отдельной
                      кнопкой, полный текст в DOM (поиск, выгрузка не затронуты). */}
                  <ClampText
                    text={tender.work_description}
                    empty=""
                    wrap={canOpenTenderCard ? (body) => (
                      <Link
                        to={`/tenders/${tender.id}`}
                        className={`row-link primary tender-desc-link${uiWork ? ' ui-title-link' : ''}`}
                        title={`${tender.work_description || ''}\n\nОткрыть тендер (Ctrl+клик или средняя кнопка — в новой вкладке)`}
                      >
                        {body}
                      </Link>
                    ) : (body) => <span className="tender-desc-link">{body}</span>}
                  />
                  {/* Путь к папке — сразу под наименованием: с него начинают
                      поиск документов, отметки ниже относятся к ходу тендера.
                      Открыть проводник кликом браузер не даёт, поэтому путь
                      копируется. */}
                  <FolderPathCell
                    value={tender.folder_path}
                    canEdit={canEditTenders}
                    onSave={(v) => handleSaveFolderPath(tender.id, v)}
                  />
                  {/* Отметки хода тендера — в одну строку, а не столбиком:
                      три плашки друг под другом делали строку в 240px. */}
                  <div className="tender-flags">
                    {/* Подразделение ВОР — только у тендеров, которые есть в
                        «ВОРах и РД» (isConstructionTender); колонки ещё нет
                        (миграция 20260927) — плашки нет. */}
                    {divisionUi && isConstructionTender(tender) && 'vor_division' in tender && (
                      <VorDivisionChip
                        value={tender.vor_division}
                        canEdit={canEditVorDivision}
                        onChange={(v) => handleChangeVorDivision(tender.id, v)}
                      />
                    )}
                    <TgPublishToggle
                      tender={tender}
                      canEdit={canToggleTgPublished}
                      onToggle={handleToggleTgPublished}
                      short
                    />
                    {/* Появляется только на подведении итогов и после него —
                        компонент решает это сам по статусу тендера. */}
                    <CompletionLetterToggle
                      tender={tender}
                      canEdit={canEditTenders}
                      onToggle={handleToggleCompletionLetter}
                      short
                    />
                  </div>
                </td>
                {!isCompletedTab && (
                  <td>
                    {canEditTenders ? (
                      <StatusDropdown
                        value={tender.status}
                        options={mainTenderStatuses(tender.department)}
                        onChange={(next) => handleStatusChange(tender.id, next)}
                        getBadgeClass={getStatusBadgeClass}
                        getDisplay={(s) =>
                          s === 'Идет тендерная процедура'
                            ? <>Идет тендерная<br />процедура</>
                            : s
                        }
                        ariaLabel="Статус тендера"
                      />
                    ) : (
                      <span className={`status-badge tp-status-badge ${getStatusBadgeClass(tender.status)}`}>
                        {tender.status}
                      </span>
                    )}
                    {renderRestartMark(tender, 'target')}
                  </td>
                )}
                {isCompletedTab && (
                  <td>
                    {(() => {
                      const winners = tenderWinnersOf(tender)
                      // Перезапущенный — «заменён № 984» вместо «Не выбран»: победителя у него и не будет.
                      const replaced = restartTargetId(tender) ? renderRestartMark(tender, 'target') : null
                      if (winners.length === 0) {
                        return replaced || <span className="responsible-empty">Не выбран</span>
                      }
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          {winners.map(w => (
                            <span key={w.id} className="winner-cell" title="Победитель">
                              <span className="winner-icon" aria-hidden><IconTrophy size={14} /></span>
                              <span className="winner-name">
                                {w.name}
                                <BlacklistMark status={w.status} />
                                {w.scope && (
                                  <span style={{ color: 'var(--text-tertiary)', fontWeight: 400 }}>
                                    {' '}— {w.scope}
                                  </span>
                                )}
                              </span>
                            </span>
                          ))}
                          {replaced}
                        </div>
                      )
                    })()}
                  </td>
                )}
                {/* Цвет просрочки — классом, а не инлайн-стилем: инлайн не знает про тему,
                    и ярко-красный #dc2626 на тёмном фоне резал глаз. */}
                <td className={`tender-period-cell ui-num ${isOverdue(tender) ? 'is-overdue' : ''}`}>
                  {breakAfterDash(formatDateRange(tender.tender_start_date, tender.tender_end_date))}
                  {isOverdue(tender) && <span className="tender-period-warn" title="Срок истёк">!</span>}
                </td>
                <td>
                  {editingResponsibleTenderId === tender.id ? (
                    <select
                      autoFocus
                      className="inline-responsible-select"
                      value={tender.responsible_contact_id || ''}
                      onChange={(e) => {
                        handleUpdateTenderResponsible(tender.id, e.target.value)
                        setEditingResponsibleTenderId(null)
                      }}
                      onBlur={() => setEditingResponsibleTenderId(null)}
                    >
                      <option value="">{uiWork ? 'Не назначен' : '— не назначен —'}</option>
                      {getResponsibleOptions(tender.responsible_contact_id).map((contact) => (
                        <option key={contact.id} value={contact.id}>
                          {contact.full_name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    canEditTenders ? (
                      <button
                        type="button"
                        className="responsible-display"
                        onClick={() => setEditingResponsibleTenderId(tender.id)}
                        title="Назначить ответственного"
                      >
                        {responsibleLabel(getResponsibleName(tender))}
                      </button>
                    ) : (
                      <span className="responsible-display" style={{ cursor: 'default' }}>
                        {responsibleLabel(getResponsibleName(tender))}
                      </span>
                    )
                  )}
                </td>
                {/* ВОРы и РД */}
                {showVorColumn && !rowHasVorPhase(tender) && noPhaseCell('ВОРы и РД')}
                {showVorColumn && rowHasVorPhase(tender) && (
                  <td>
                    <div className="phase-cell">
                      {(() => {
                        const s = tender.vor_status || 'not_started'
                        const hasDocs = (vorDocCounts[tender.id] || 0) > 0
                        if (s === 'not_required') {
                          return <span className="phase-done" title="ВОР не требуется">{notRequiredLabel}</span>
                        }
                        if (s === 'completed') {
                          return (tender.vor_link || hasDocs)
                            ? <span className="phase-done" title="ВОР готов">✓ Готово</span>
                            : <span className="phase-warn" title="Статус «Завершён», но нет ни ссылки, ни документа">⚠ Нет файла</span>
                        }
                        if (s === 'in_progress') {
                          return <span className="phase-progress" title="В работе">В работе</span>
                        }
                        return <span className="phase-pending" title="Не начат">Не начат</span>
                      })()}
                      {/* «Открыть» и документы — одной строкой в плотном реестре
                          (без него обёртка display: contents — вид прежний). */}
                      <span className="phase-actions">
                        {tender.vor_link && (
                          <a
                            href={tender.vor_link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="link"
                          >
                            Открыть
                          </a>
                        )}
                        <button
                          type="button"
                          className="tp-docs-btn"
                          onClick={() => setVorDocsModalTenderId(tender.id)}
                          title="Документы ВОР и РД"
                          aria-label={`Документы ВОР и РД${vorDocCounts[tender.id] ? `: ${vorDocCounts[tender.id]}` : ''}`}
                        >
                          <span className="tp-docs-btn-inner">
                            <PaperclipIcon size={12} />
                            {vorDocCounts[tender.id] ? vorDocCounts[tender.id] : ''}
                          </span>
                        </button>
                      </span>
                    </div>
                    {/* Срок подготовки ВОР; просроченный (ВОР не закрыт) — красным. */}
                    {tender.vor_end_date && (() => {
                      const closed = ['completed', 'not_required'].includes(tender.vor_status)
                      const overdue = !closed && !!tender.vor_end_date
                        && tender.vor_end_date < new Date().toISOString().slice(0, 10)
                      return (
                        <div
                          className={`vor-phase-dates${overdue ? ' is-overdue' : ''}`}
                          title={overdue ? 'Срок подготовки ВОР истёк' : 'Срок подготовки ВОР'}
                        >
                          {breakAfterDash(formatShortDateRange(vorStartDate(tender), tender.vor_end_date))}
                        </div>
                      )
                    })()}
                    {vorResponsibleName(tender) && (
                      <div className="tp-sub-line">
                        <PersonName full={vorResponsibleName(tender)} />
                      </div>
                    )}
                  </td>
                )}
                {/* Тендерный пакет */}
                <td>
                    <div className="phase-cell phase-cell--actions">
                    {tender.tender_package_link ? (
                      <div className="link-with-edit">
                        <a
                          href={tender.tender_package_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="link"
                        >
                          Открыть
                        </a>
                        {canEditTenders && (
                          <button
                            type="button"
                            className="btn-icon btn-edit"
                            onClick={() => handleUpdateTenderLink(tender.id, 'tender_package_link', tender.tender_package_link)}
                            title="Изменить ссылку"
                            aria-label="Изменить ссылку на тендерный пакет"
                          ><IconPencil size={14} /></button>
                        )}
                      </div>
                    ) : (
                      canEditTenders ? (
                        <button
                          type="button"
                          className="tp-add-link"
                          onClick={() => handleUpdateTenderLink(tender.id, 'tender_package_link', '')}
                          title="Добавить ссылку на тендерный пакет"
                        >+ ссылка</button>
                      ) : (
                        !((packageDocCounts[tender.id] || 0) > 0) && (
                          <span className="tp-dash">—</span>
                        )
                      )
                    )}
                    {(canEditTenders || (packageDocCounts[tender.id] || 0) > 0) && (
                      <button
                        type="button"
                        className="tp-docs-btn"
                        onClick={() => setPackageDocsModalTenderId(tender.id)}
                        title="Документы тендерного пакета"
                        aria-label={`Документы тендерного пакета${packageDocCounts[tender.id] ? `: ${packageDocCounts[tender.id]}` : ''}`}
                      >
                        <span className="tp-docs-btn-inner">
                          <PaperclipIcon size={12} />
                          {packageDocCounts[tender.id] ? packageDocCounts[tender.id] : ''}
                        </span>
                      </button>
                    )}
                    </div>
                    {/* Проверка РД — только основное строительство. */}
                    {rowIsConstruction(tender) && (
                      <div className="tender-rd-check">
                        <RdCheckToggle tender={tender} canEdit={canEditTenders} onToggle={handleToggleRdChecked} />
                      </div>
                    )}
                  </td>
                {/* План затрат */}
                {showPlanColumn && !rowIsConstruction(tender) && noPhaseCell('План затрат')}
                {showPlanColumn && rowIsConstruction(tender) && (
                  <td>
                    <div className="phase-cell">
                      {(() => {
                        const s = tender.cost_plan_status || 'not_started'
                        if (s === 'not_required') {
                          return <span className="phase-done" title="План затрат не требуется">{notRequiredLabel}</span>
                        }
                        if (s === 'completed') {
                          return tender.cost_plan_link
                            ? <span className="phase-done" title="План затрат готов">✓ Готово</span>
                            : <span className="phase-warn" title="Статус «Завершён», но ссылка не указана">⚠ Нет ссылки</span>
                        }
                        if (s === 'awaiting_kp') {
                          return <span className="phase-awaiting" title="План затрат ждёт КП подрядчиков">Ожидание КП</span>
                        }
                        if (s === 'in_progress') {
                          return <span className="phase-progress" title="В работе">В работе</span>
                        }
                        return <span className="phase-pending" title="Не начат">Не начат</span>
                      })()}
                      {tender.cost_plan_link && (
                        <a
                          href={tender.cost_plan_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="link"
                        >
                          Открыть
                        </a>
                      )}
                    </div>
                    {tender.cost_plan_responsible?.full_name && (
                      <div className="tp-sub-line">
                        {uiWork
                          ? <PersonName full={tender.cost_plan_responsible.full_name} />
                          : tender.cost_plan_responsible.full_name}
                      </div>
                    )}
                  </td>
                )}
                {/* Тендер на материалы (дочерний) — только в основном строительстве */}
                {showMatColumn && !rowIsConstruction(tender) && noPhaseCell('Тендер на материалы')}
                {showMatColumn && rowIsConstruction(tender) && (
                  <td>
                    {tender.materials_tender ? (
                      <div className="phase-cell">
                        {(() => {
                          const s = tender.materials_tender.status
                          if (s === 'Завершён' || s === 'Завершен') {
                            return <span className="phase-done" title="Тендер на материалы завершён">✓ Завершён</span>
                          }
                          if (s === 'В работе') {
                            return <span className="phase-progress" title="В работе">В работе</span>
                          }
                          if (s === 'Не требуется' || s === 'Не нужно') {
                            return <span className="phase-done" title="Тендер на материалы не требуется">{notRequiredLabel}</span>
                          }
                          return <span className="phase-pending" title={s || 'Не начат'}>{s || 'Не начат'}</span>
                        })()}
                        {tender.materials_tender.materials_proposal_link && (
                          <a
                            href={tender.materials_tender.materials_proposal_link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="link"
                            title="Открыть КП на материалы"
                          >
                            Открыть
                          </a>
                        )}
                      </div>
                    ) : (
                      // Task 289: ручное создание тендера на материалы запрещено —
                      // материал создаётся автоматически при создании основного тендера.
                      // Если у тендера нет материала (исторические данные или ошибка) —
                      // показываем прочерк, а не предлагаем создать вручную.
                      <span className="tp-dash" title="Тендер на материалы не создан">—</span>
                    )}
                  </td>
                )}
                {/* Сводная КП */}
                {!compactView && (
                  <td>
                    {tender.summary_proposal_link ? (
                      <div className="link-with-edit">
                        <a
                          href={tender.summary_proposal_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="link"
                        >
                          Открыть
                        </a>
                        {canEditTenders && (
                          <button
                            type="button"
                            className="btn-icon btn-edit"
                            onClick={() => handleUpdateTenderLink(tender.id, 'summary_proposal_link', tender.summary_proposal_link)}
                            title="Изменить ссылку"
                            aria-label="Изменить ссылку на сводную КП"
                          ><IconPencil size={14} /></button>
                        )}
                      </div>
                    ) : (
                      canEditTenders ? (
                        <button
                          type="button"
                          className="tp-add-link"
                          onClick={() => handleUpdateTenderLink(tender.id, 'summary_proposal_link', '')}
                          title="Добавить ссылку на сводную КП"
                        >+ ссылка</button>
                      ) : (
                        <span className="tp-dash">—</span>
                      )
                    )}
                  </td>
                )}
                <td className="actions-cell">
                  {activeTab === 'deleted' ? (
                    <>
                      {canEditTenders && (
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => handleRestoreTender(tender.id, tenderObjectName(tender, 'тендер'))}
                          title="Восстановить"
                          aria-label="Восстановить тендер"
                        >
                          <IconRestore />
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          className="btn-icon btn-delete"
                          onClick={() => handleHardDeleteTender(tender.id, tenderObjectName(tender, 'тендер'))}
                          title="Удалить безвозвратно (только для администратора)"
                          aria-label="Удалить тендер безвозвратно"
                        >
                          <IconTrash />
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => handleShowLetterForTender(tender)}
                        title="Шаблон письма подрядчикам"
                        aria-label="Шаблон письма подрядчикам"
                      >
                        <IconLetter />
                      </button>
                      {canEditTenders && (
                        <button
                          type="button"
                          className="btn-icon btn-edit"
                          onClick={() => handleEditTender(tender)}
                          title="Редактировать"
                          aria-label="Редактировать тендер"
                        >
                          <IconPencil />
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          className="btn-icon btn-delete"
                          onClick={() =>
                            handleDeleteTender(tender.id, tenderObjectName(tender, 'тендер'))
                          }
                          title="В корзину (только для администратора)"
                          aria-label="Переместить тендер в корзину"
                        >
                          <IconTrash />
                        </button>
                      )}
                    </>
                  )}
                </td>
              </tr>
              {expandedTenderId === tender.id && (
                <tr className="vt-part">
                  <td colSpan={mainTableColSpan} className="expanded-cp-row">
                    {/* Примечание по тендеру — первым, до списка участников:
                        это общий контекст, с которым читают всю таблицу. */}
                    {notesFor(tender).visible && (
                      <div className="tender-notes-block">
                        <div className="tender-notes-head">
                          <span className="tender-notes-title">Примечание по тендеру</span>
                          <div className="tc-notes-tools">
                            {notesFor(tender).editable && tenderNotesEdit?.tenderId !== tender.id && (
                              <button
                                type="button"
                                className="tc-notes-icon"
                                onClick={() => setTenderNotesEdit({ tenderId: tender.id, draft: tender.notes || '' })}
                                title="Редактировать примечание"
                                aria-label="Редактировать примечание"
                              >
                                <PencilIcon />
                              </button>
                            )}
                            <button
                              type="button"
                              className="tc-notes-icon"
                              onClick={() => openTenderNotesHistory(tender)}
                              title="История изменений примечания"
                              aria-label="История изменений примечания"
                            >
                              <HistoryIcon />
                            </button>
                          </div>
                        </div>
                        {tenderNotesEdit?.tenderId === tender.id ? (
                          <div className="tc-notes-edit">
                            <textarea
                              className="tc-notes-textarea"
                              autoFocus
                              ref={(el) => {
                                if (el) {
                                  el.style.height = 'auto'
                                  el.style.height = Math.max(el.scrollHeight, 72) + 'px'
                                }
                              }}
                              value={tenderNotesEdit.draft}
                              onChange={(e) => {
                                const value = e.target.value
                                e.target.style.height = 'auto'
                                e.target.style.height = Math.max(e.target.scrollHeight, 72) + 'px'
                                setTenderNotesEdit(prev => (prev && prev.tenderId === tender.id ? { ...prev, draft: value } : prev))
                              }}
                              placeholder="Примечание по тендеру…"
                              rows={3}
                            />
                            <div className="tc-notes-actions">
                              <button
                                type="button"
                                className="tc-notes-btn tc-notes-btn-save"
                                onClick={() => handleSaveTenderNotes(tender)}
                                disabled={savingNotes}
                              >
                                {savingNotes ? 'Сохранение…' : 'Сохранить'}
                              </button>
                              <button
                                type="button"
                                className="tc-notes-btn tc-notes-btn-cancel"
                                onClick={() => setTenderNotesEdit(null)}
                                disabled={savingNotes}
                              >
                                Отмена
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className={`tender-notes-text${tender.notes ? '' : ' is-empty'}`}>
                            {tender.notes || 'Примечание не заполнено'}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="expanded-cp-toolbar">
                      {canEditTenders && (
                        <button
                          className="btn-primary"
                          onClick={() => {
                            setSelectedTenderForCounterparty(tender.id)
                            // Сбрасываем поиск/фильтр ПРИ ОТКРЫТИИ, а не только при
                            // закрытии: иначе оставшийся с прошлого раза фильтр молча
                            // прячет часть контрагентов, и кажется, что компании нет.
                            setCounterpartySearchQuery('')
                            setCounterpartyWorkTypeFilter('')
                            setSelectedCounterpartyIds([])
                            setShowAddCounterpartyModal(true)
                          }}
                        >
                          + Добавить контрагента
                        </button>
                      )}
                      {!isScopedManager && tenderCounterparties[tender.id] && tenderCounterparties[tender.id].length > 0 && (
                        <button
                          className="btn-secondary"
                          onClick={() => handleCopyEmailsForTender(tender.id)}
                          title="Скопировать все email-адреса контрагентов в буфер обмена"
                        >
                          {copiedEmailsTenderId === tender.id ? '✓ Скопировано' : <><IconLetter size={14} /> Копировать email</>}
                        </button>
                      )}
                      {tenderCounterparties[tender.id]?.length > 0 && (
                        <ParticipantsCollapseToggle collapsed={cpCollapsed} onChange={setCpCollapsed} />
                      )}
                    </div>
                    {!isMaterialsView && (
                      <BidRequestsBlock
                        tenderId={tender.id}
                        canEdit={canEdit('tenders')}
                        onDecided={({ request, accepted }) => {
                          fetchBidRequestCounts([tender.id], { partial: true })
                          if (!accepted) return
                          fetchTenderCounterparties(tender.id)
                          fetchTenderProposalCounts([tender.id])
                          logTenderEvent(tender.id, 'participant_added', {
                            fieldName: 'participants',
                            newValue: { id: request.counterparty_id, name: request.counterparties?.name || null },
                            description: `Добавлен участник по заявке с сайта: ${request.counterparties?.name || '—'}`,
                          })
                        }}
                      />
                    )}
                    {tenderCounterparties[tender.id] && tenderCounterparties[tender.id].length > 0 ? (
                      <div className="expanded-cp-table-wrap">
                        <table className={`data-table tc-table${cpCollapsed ? ' is-compact' : ''}`} style={{ margin: 0 }}>
                          <thead>
                            <tr>
                              {canEditTenders && <th style={{ width: '26px' }}></th>}
                              <th style={{ width: '40px' }}>№</th>
                              {/* 29.10.2026, по просьбе пользователя: статус — под названием компании,
                                  контакты — сразу за ней, затем КП и документы, примечание — справа. */}
                              <th className="tc-col-company">Наименование компании</th>
                              <th className="tc-col-contacts">Контакты</th>
                              <th className="tc-col-files">КП / Документы</th>
                              {notesFor(tender).visible && <th className="tc-col-notes">Примечание</th>}
                              {/* Удалить участника — только с правом правки: без него колонка
                                  стояла пустой справа (экономист, инженер, 30.10.2026). */}
                              {canEditTenders && <th style={{ width: '48px' }}></th>}
                            </tr>
                          </thead>
                          <tbody>
                            {tenderCounterparties[tender.id].map((tc, index) => (
                              <tr
                                key={tc.id}
                                className={`${draggedTc?.id === tc.id ? 'tc-dragging' : ''}${tcDragOver?.id === tc.id ? ` tc-drop-${tcDragOver.position}` : ''}`}
                                onDragOver={!canEditTenders ? undefined : (e) => {
                                  e.preventDefault()
                                  e.dataTransfer.dropEffect = 'move'
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  const position = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
                                  if (tc.id === draggedTc?.id) { setTcDragOver(null); return }
                                  setTcDragOver(prev => (prev?.id === tc.id && prev?.position === position) ? prev : { id: tc.id, position })
                                }}
                                onDragLeave={!canEditTenders ? undefined : () => setTcDragOver(prev => prev?.id === tc.id ? null : prev)}
                                onDrop={!canEditTenders ? undefined : (e) => {
                                  e.preventDefault()
                                  const draggedId = e.dataTransfer.getData('text/plain')
                                  handleReorderTc(tender.id, draggedId, tc.id)
                                }}
                              >
                                {canEditTenders && (
                                  <td className="tc-drag-cell">
                                    <span
                                      className="tc-drag-handle"
                                      draggable
                                      title="Перетащите, чтобы изменить порядок"
                                      onDragStart={(e) => {
                                        e.dataTransfer.effectAllowed = 'move'
                                        e.dataTransfer.setData('text/plain', tc.id)
                                        setDraggedTc({ tenderId: tender.id, id: tc.id })
                                      }}
                                      onDragEnd={() => { setDraggedTc(null); setTcDragOver(null) }}
                                    >⋮⋮</span>
                                  </td>
                                )}
                                <td style={{ textAlign: 'center', color: 'var(--text-tertiary)' }}>
                                  {index + 1}
                                </td>
                                <td className="tc-company-cell">
                                  {/* ИНН — в подсказке названия: в строке он почти не нужен, а место занимал. */}
                                  <div className="tc-company-name" title={tc.counterparties?.inn ? `ИНН ${tc.counterparties.inn}` : undefined}>
                                    {tc.counterparties?.name}
                                    <BlacklistMark status={tc.counterparties?.status} />
                                  </div>
                                  {tc.counterparties?.work_type && (
                                    <div className="tc-company-sub" title={tc.counterparties.work_type}>
                                      {tc.counterparties.work_type}
                                    </div>
                                  )}
                                  <div className="tc-company-status">
                                    <ParticipantStatusSelect
                                      value={tc.status}
                                      onChange={(v) => handleUpdateCounterpartyStatus(tender.id, tc.id, v)}
                                      disabled={!canEditTenders}
                                    />
                                  </div>
                                </td>
                                <td>
                                  <ParticipantContacts contacts={tc.counterparties?.counterparty_contacts} compact={cpCollapsed} />
                                </td>
                                <td>
                                  <TenderCounterpartyFiles
                                    tenderId={tender.id}
                                    counterpartyId={tc.counterparty_id}
                                    canEdit={canEditTenders}
                                    tender={tender}
                                    counterpartyName={tc.counterparties?.name}
                                    collapsed={cpCollapsed}
                                  />
                                </td>
                                {notesFor(tender).visible && (
                                <td className="tc-notes-cell">
                                  {notesEdit?.tcId === tc.id ? (
                                    <div className="tc-notes-edit">
                                      <textarea
                                        className="tc-notes-textarea"
                                        autoFocus
                                        ref={(el) => {
                                          if (el) {
                                            el.style.height = 'auto'
                                            el.style.height = Math.max(el.scrollHeight, 56) + 'px'
                                          }
                                        }}
                                        value={notesEdit.draft}
                                        onChange={(e) => {
                                          const value = e.target.value
                                          e.target.style.height = 'auto'
                                          e.target.style.height = Math.max(e.target.scrollHeight, 56) + 'px'
                                          setNotesEdit(prev => (prev && prev.tcId === tc.id ? { ...prev, draft: value } : prev))
                                        }}
                                        placeholder="Примечание…"
                                        rows={2}
                                      />
                                      <div className="tc-notes-actions">
                                        <button
                                          type="button"
                                          className="tc-notes-btn tc-notes-btn-save"
                                          onClick={() => handleSaveCounterpartyNotes(tender.id, tc)}
                                          disabled={savingNotes}
                                        >
                                          {savingNotes ? 'Сохранение…' : 'Сохранить'}
                                        </button>
                                        <button
                                          type="button"
                                          className="tc-notes-btn tc-notes-btn-cancel"
                                          onClick={() => setNotesEdit(null)}
                                          disabled={savingNotes}
                                        >
                                          Отмена
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="tc-notes-view">
                                      <div
                                        className={`tc-notes-text${tc.notes ? '' : ' is-empty'}`}
                                        title={cpCollapsed && tc.notes ? tc.notes : undefined}
                                      >
                                        {tc.notes || 'Примечание не заполнено'}
                                      </div>
                                      <div className="tc-notes-tools">
                                        {notesFor(tender).editable && (
                                          <button
                                            type="button"
                                            className="tc-notes-icon"
                                            onClick={() => setNotesEdit({ tcId: tc.id, draft: tc.notes || '' })}
                                            title="Редактировать примечание"
                                            aria-label="Редактировать примечание"
                                          >
                                            <PencilIcon />
                                          </button>
                                        )}
                                        {/* История только для чтения — доступна всем, кто видит колонку */}
                                        <button
                                          type="button"
                                          className="tc-notes-icon"
                                          onClick={() => openNotesHistory(tender.id, tc)}
                                          title="История изменений примечания"
                                          aria-label="История изменений примечания"
                                        >
                                          <HistoryIcon />
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </td>
                                )}
                                {canEditTenders && (
                                  <td style={{ textAlign: 'center' }}>
                                    <button
                                      type="button"
                                      className="btn-icon btn-delete"
                                      onClick={() => handleRemoveCounterpartyFromTender(tender.id, tc.id)}
                                      title="Удалить из тендера"
                                      aria-label="Удалить контрагента из тендера"
                                    >
                                      <IconTrash />
                                    </button>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : loadingCounterparties.has(tender.id) ? (
                      <div className="expanded-cp-loading">
                        <span className="expanded-cp-spinner" aria-hidden />
                        <span>Загрузка подрядчиков…</span>
                      </div>
                    ) : (
                      <p className="expanded-cp-empty">
                        Контрагенты еще не добавлены к этому тендеру
                      </p>
                    )}
                  </td>
                </tr>
              )}
            </React.Fragment>
  )

  return (
    <div className={`tenders-page${uiWork ? ' ui-work' : ''}${denseRegistry ? ' tp-dense' : ''}${denseRegistry && !deptCols.vor ? ' tp-dept-other' : ''}${denseRegistry && deptCols.vor && !deptCols.construction ? ' tp-dept-vor' : ''}${deptsSwitching ? ' tp-switching' : ''}${isMaterialsView ? ' tp-dense-mat' : ''}`}>
      {/* Акцент шапки — тон направления: разделы отличаются с одного взгляда. */}
      <div className={`page-header page-header-tenders hdr-tone--${headerTone}`}>
        <h2>
          <IconTile tone={headerTone} className="page-icon-tile"><HeaderIcon size={17} /></IconTile>
          {pageTitle}
        </h2>
        {!isMaterialsView && renderDeptSwitch()}
        <div className="tp-header-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          {/* Признак живого соединения: пока горит, правки коллег приезжают сами
              и обновлять страницу не нужно. */}
          {countsFailed > 0 && (
            <button
              type="button"
              className="tp-counts-warn"
              onClick={() => fetchTenderProposalCounts()}
              title="Часть счётчиков участников не загрузилась. Нажмите, чтобы повторить"
            >
              Счётчики КП: не загрузилось {countsFailed} — повторить
            </button>
          )}
          <span
            className={`tp-live${liveTenders ? ' is-on' : ''}`}
            title={liveTenders
              ? 'Изменения коллег появляются здесь сразу — страницу обновлять не нужно'
              : 'Нет связи для онлайн-обновлений: данные обновятся при действии или после перезагрузки'}
          >
            <span className="tp-live-dot" aria-hidden />
            {liveTenders ? 'Онлайн' : 'Не в сети'}
          </span>
          {/* Путь к общей папке всего раздела тендеров — один на все направления
              (app_settings). Путь к папке конкретного тендера — в его строке. */}
          <RootFolderPathButton
            settingKey={rootFolderKey}
            fallbackKey="tenders_root_folder_path"
            title={`Общая папка — ${rootFolderTitle}`}
            canEdit={canEditTenders}
            placeholder="\\192.168.5.55\SharA_Tender\Отдел Субподряда\4. Тендеры"
            onValueChange={setRootFolderPath}
            // Ссылка на общую папку в Google Drive — пока только у основного строительства.
            driveLinkKey={!isMaterialsView && primaryDept === 'construction' ? 'tenders_drive_folder_link:construction' : undefined}
          />
          {/* task 435: сотрудники СТО переехали внутрь окна «Документы» —
              отдельной кнопке в шапке там было тесно. */}
          {/* Документы раздела — рядом с путём к общей папке: и то, и другое
              про хранилище и материалы, а не про список тендеров. */}
          {!isMaterialsView && (
            <button
              type="button"
              className="btn-view-toggle"
              onClick={() => { setDocsInitialTab(null); setDocsSiteObjectId(null); setShowDocsMenu(true) }}
              title="Материалы и инструменты раздела: шаблон письма, структура хранения"
            >
              <IconDocsStack size={15} />
              <span>Документы</span>
            </button>
          )}
          {/* Совместные тендеры идут по своему порядку (согласование списка с
              Заказчиком и Застройщиком, комиссия, переторжка, ДС к ДГП) —
              инструкция по нему вынесена отдельной кнопкой, чтобы её не искали
              во вкладках. Общих тендеров эти правила не касаются. */}
          {!isMaterialsView && depts.includes('joint') && (
            <button
              type="button"
              className="btn-view-toggle"
              onClick={() => { setDocsInitialTab('joint'); setShowDocsMenu(true) }}
              title="Инструкция инженеру СУ-10 по совместным тендерам: порядок, документы, правила, контроль"
            >
              <IconJoint size={15} />
              <span>Инструкция</span>
            </button>
          )}
          {/* У тендеров на материалы окна «Документы» нет, поэтому структура
              хранения остаётся у них отдельной кнопкой. */}
          {isMaterialsView && (
            <button
              type="button"
              onClick={() => setShowStorageStructure(true)}
              className="btn-view-toggle is-icon-only"
              title="Структура хранения документов"
              aria-label="Структура хранения документов"
            >
              <IconFolderTree size={16} />
            </button>
          )}
          {hasConstruction && !isScopedManager && (
            <div className="tender-resp-chip-wrap">
              <button
                type="button"
                className={`tender-resp-chip${respMenuOpen ? ' is-open' : ''}${isAdmin ? ' is-clickable' : ''}`}
                onClick={() => isAdmin && setRespMenuOpen(o => !o)}
                title={`Дежурный по тендерам на этой неделе: ${currentResponsible}${isAdmin ? ' — нажмите, чтобы изменить' : ''}`}
                aria-haspopup={isAdmin ? 'listbox' : undefined}
                aria-expanded={isAdmin ? respMenuOpen : undefined}
              >
                <svg className="tender-resp-chip-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
                <span className="tender-resp-chip-label">Дежурный по тендерам:</span>
                <span className="tender-resp-chip-name"><PersonName full={currentResponsible} /></span>
                {overrideActive && <span className="tender-resp-chip-dot" title="ручная замена на неделю" aria-hidden />}
                {isAdmin && <span className="tender-resp-chip-caret" aria-hidden>▾</span>}
              </button>
              {isAdmin && respMenuOpen && (
                <div className="tender-resp-menu" role="listbox">
                  <div className="tender-resp-menu-head">Дежурный на неделю</div>
                  <button
                    type="button"
                    className={`tender-resp-menu-item${!overrideActive ? ' is-current' : ''}`}
                    onClick={() => { handleClearResponsible(); setRespMenuOpen(false) }}
                  >
                    Авто (по расписанию)
                    {!overrideActive && <span className="tender-resp-menu-check" aria-hidden>✓</span>}
                  </button>
                  {TENDER_RESPONSIBLES.map((n) => (
                    <button
                      type="button"
                      key={n}
                      className={`tender-resp-menu-item${overrideActive && currentResponsible === n ? ' is-current' : ''}`}
                      onClick={() => { handleSetResponsible(n); setRespMenuOpen(false) }}
                    >
                      {n}
                      {overrideActive && currentResponsible === n && <span className="tender-resp-menu-check" aria-hidden>✓</span>}
                    </button>
                  ))}
                  <div className="tender-resp-menu-hint">Меняется автоматически каждую неделю с понедельника. Ручная замена — до конца недели.</div>
                </div>
              )}
            </div>
          )}
          {/* «Шаблон письма», «Структура хранения» и предпросмотр напоминания
              переехали на вкладку «Документы»: шапка была перегружена. */}
          <button
            type="button"
            className="btn-view-toggle"
            onClick={handleExportRegistry}
            disabled={exportingRegistry || tenders.length === 0}
            title="Выгрузить весь реестр в Excel, включая шифры РД"
          >
            <IconFileSpreadsheet size={15} />
            <span>{exportingRegistry ? 'Выгрузка…' : 'Excel'}</span>
          </button>
          {/* На телефоне таблицы нет — переключать столбцы нечего. */}
          {!isMaterialsView && !isPhone && (
            <button
              type="button"
              className={`btn-view-toggle ${compactView ? 'active' : ''}`}
              onClick={() => setCompactView(v => !v)}
              title={compactView
                ? 'Показать все столбцы'
                : 'Скрыть столбцы: ВОРы и РД, План затрат, Тендер на материалы, Сводная КП'}
            >
              {compactView ? <IconColumnsWide size={15} /> : <IconColumns size={15} />}
              <span>{compactView ? 'Все столбцы' : 'Компактный вид'}</span>
            </button>
          )}
          {canEditTenders && (
            <button className="btn-primary" onClick={handleAddNew}>
              + Добавить тендер
            </button>
          )}
        </div>
      </div>

      {/* task 212: Вкладки — «Все тендеры» + по каждому статусу + Шаблон + Удалённые */}
      <div className={`tender-tabs${isMaterialsView ? ' tender-tabs--simple' : ''}`}>
        <button
          className={`tender-tab ${activeTab === 'all' ? 'active' : ''}`}
          onClick={() => setActiveTab('all')}
        >
          Все тендеры
          {allTendersCount > 0 && (
            <span className="tender-tab-count">{allTendersCount}</span>
          )}
        </button>
        {(() => {
          const statusActive = currentStatusOptions.includes(activeTab)
          // У тендеров на материалы статусов четыре — вкладки всегда видны,
          // без кнопки «Статусы тендеров» (решение 29.10).
          const statusesShown = isMaterialsView || statusMenuOpen
          return (
            <>
              {!isMaterialsView && (
                <button
                  type="button"
                  className={`tender-tab tender-tab-status-toggle ${statusActive ? 'active' : ''} ${statusMenuOpen ? 'open' : ''}`}
                  onClick={() => setStatusMenuOpen(o => !o)}
                  aria-expanded={statusMenuOpen}
                  title="Развернуть/свернуть статусы тендеров"
                >
                  Статусы тендеров
                  <span className="tender-tab-chevron" aria-hidden>▸</span>
                </button>
              )}
              {statusesShown && currentStatusOptions.map(s => (
                <button
                  key={s}
                  className={`tender-tab tender-tab-status ${activeTab === s ? 'active' : ''}`}
                  onClick={() => setActiveTab(s)}
                >
                  {s}
                  {statusCounts[s] > 0 && (
                    <span className={`tender-tab-count ${isCompletedStatus(s) ? 'completed' : ''}`}>
                      {statusCounts[s]}
                    </span>
                  )}
                </button>
              ))}
            </>
          )
        })()}
        {/* task 194: «Удалённые» — в самой правой части */}
        <button
          className={`tender-tab tender-tab-deleted ${activeTab === 'deleted' ? 'active' : ''}`}
          onClick={() => setActiveTab('deleted')}
        >
          Удалённые
          {deletedTendersCount > 0 && (
            <span className="tender-tab-count">{deletedTendersCount}</span>
          )}
        </button>
      </div>

      {/* Фильтры и таблица (скрываем на вкладке шаблона) */}
      {activeTab !== 'template' && (<>
      <div className={`tp-filters${isPhone && !mobileFiltersOpen ? ' is-collapsed' : ''}`}>
        {isPhone && (
          <button
            type="button"
            className={`tp-filters-toggle${mobileFiltersOpen ? ' is-open' : ''}`}
            onClick={() => setMobileFiltersOpen(o => !o)}
            aria-expanded={mobileFiltersOpen}
          >
            Фильтры
            {(objectFilter.length + responsibleFilter.length + statusFilter.length + priorityFilter.length + (divisionFilterOn ? divisionFilter.length : 0)) > 0 && (
              <span className="tp-filters-count">{objectFilter.length + responsibleFilter.length + statusFilter.length + priorityFilter.length + (divisionFilterOn ? divisionFilter.length : 0)}</span>
            )}
            <span className="tp-filters-chevron" aria-hidden>▾</span>
          </button>
        )}
        <div className={`tenders-search-wrap${uiWork ? ' ui-search' : ''}`}>
          {uiWork && <IconSearch />}
          {/* Короткая подсказка помещается целиком; где ищет поле — в aria-label. */}
          <input
            type="search"
            className="tp-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={uiWork ? '№, объект, адрес, описание' : 'Поиск по № тендера, объекту, адресу, описанию работ…'}
            aria-label="Поиск по номеру тендера, объекту, адресу и описанию работ"
          />
        </div>

        <div className="tender-filter-item">
          <span className="tender-filter-label">Объект:</span>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Начните вводить объект…"
            allLabel="Все объекты"
            icon={<IconObject size={15} />}
            value={objectFilter}
            onChange={setObjectFilter}
            options={tenderObjects.map(obj => ({
              value: obj.id,
              label: showObjectDeptBadge && objectDeptBadge(obj.status)
                ? `${obj.name} · ${objectDeptBadge(obj.status)}`
                : obj.name,
            }))}
          />
        </div>

        {/* task 212: фильтр по статусу нужен только на вкладке «Все тендеры» —
            на вкладке конкретного статуса список уже отфильтрован */}
        {activeTab === 'all' && (
        <div className="tender-filter-item">
          <span className="tender-filter-label">Статус:</span>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Поиск статуса…"
            allLabel="Все статусы"
            icon={<IconTag size={15} />}
            value={statusFilter}
            onChange={setStatusFilter}
            options={currentStatusOptions.map(s => ({ value: s, label: s }))}
          />
        </div>
        )}

        {isMaterialsView && (
        <div className="tender-filter-item">
          <span className="tender-filter-label">Приоритет:</span>
          <FilterDropdown
            label=""
            multiple
            allLabel="Все приоритеты"
            icon={<IconTag size={15} />}
            value={priorityFilter}
            onChange={setPriorityFilter}
            options={[
              ...MATERIALS_PRIORITY_OPTIONS.slice().reverse(),
              { value: '__none__', label: 'Не указан' },
            ]}
          />
        </div>
        )}

        {/* На компьютере фильтр — в заголовке «Описание работ»; на телефоне
            шапки таблицы нет, поэтому он здесь. */}
        {divisionUi && isPhone && (
        <div className="tender-filter-item">
          <span className="tender-filter-label">Подразделение:</span>
          <VorDivisionFilter value={divisionFilter} onChange={setDivisionFilter} counts={divisionCounts} />
        </div>
        )}

        <div className="tender-filter-item">
          <span className="tender-filter-label">Ответственный:</span>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Поиск сотрудника…"
            allLabel="Все ответственные"
            icon={<IconUser size={15} />}
            value={responsibleFilter}
            onChange={setResponsibleFilter}
            options={[
              { value: '__unassigned__', label: uiWork ? 'Не назначен' : '— Не назначен —' },
              // Тендеры на материалы: сотрудники снабжения, назначенные из реестра.
              ...(isMaterialsView
                ? [...new Map(tenders
                    .filter(t => !t.deleted_at && t.materials_resp_user_id)
                    .map(t => [t.materials_resp_user_id, t.materials_resp_name || 'Сотрудник снабжения'])
                  ).entries()]
                    .sort((a, b) => a[1].localeCompare(b[1], 'ru'))
                    .map(([id, name]) => ({ value: `supply:${id}`, label: name }))
                : []),
              ...responsibleContacts
                .filter(c => tenders.some(t => !t.deleted_at
                  && t.responsible_contact_id === c.id
                  && !(isMaterialsView && t.materials_resp_user_id)))
                .map(c => ({ value: c.id, label: c.full_name })),
            ]}
          />
        </div>

        {(objectFilter.length > 0 || responsibleFilter.length > 0 || statusFilter.length > 0 || priorityFilter.length > 0 || divisionFilterOn || searchQuery) && (
          <button
            type="button"
            className="tp-filters-reset"
            onClick={() => { setObjectFilter([]); setResponsibleFilter([]); setStatusFilter([]); setPriorityFilter([]); setDivisionFilter([]); setSearchQuery('') }}
          >
            Сбросить все
          </button>
        )}
      </div>

      {isPhone ? (
        sortedTenders.length === 0 ? (
          <div className="no-data" style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-tertiary)' }}>
            Тендеры не найдены
          </div>
        ) : (
          /* Телефон: плотный список, как строки реестра на компьютере — номер и
             объект в строку, описание в две строки, срок, ответственный и КП одной
             строкой, под ней статус и отметки мелкими кнопками. Статус не рядом с
             объектом: там он съедал половину строки и обрезал название. Прежняя
             карточка (подписи «метка — значение», отметки во всю ширину, кнопка
             «Открыть тендер») занимала 270–320 px: на экран помещалось два тендера. */
          <ul className="tp-mlist">
            {sortedTenders.map((tender) => {
              const overdue = isOverdue(tender)
              const rowOverdue = overdue || (isMaterialsView && isMaterialsOverdue(tender))
              const kp = tenderProposalCounts[tender.id]
              const supply = isMaterialsView ? supplyProgress.get(tender.parent_tender_id || tender.id) : null
              const respName = tender.responsible_contact?.full_name
              const period = tender.parent_tender
                ? formatShortDateRange(tender.parent_tender.tender_start_date, tender.parent_tender.tender_end_date)
                : formatShortDateRange(tender.tender_start_date, tender.tender_end_date)
              return (
                <li key={tender.id} className={`tp-mrow${rowOverdue ? ' is-overdue' : ''}`}>
                  {/* Ссылка — только информационная часть. Отметки и путь к папке
                      вынесены из неё: внутри ссылки их тапы то уводили со страницы,
                      то глушили переход в тендер. */}
                  {/* Тендер на материалы — в его расценку (она открыта и снабжению); основной — в карточку. */}
                  <Link
                    to={isMaterialsView ? `/tenders/materials/${tender.id}/pricing` : (canOpenTenderCard ? `/tenders/${tender.id}` : '#')}
                    className="tp-mrow-main"
                    onClick={(e) => { if (!isMaterialsView && !canOpenTenderCard) e.preventDefault() }}
                  >
                    <span className="tp-mrow-top">
                      <span className="tp-mrow-num">№{tenderNumberOf(tender) ?? '—'}</span>
                      <span className="tp-mrow-obj">{tenderObjectName(tender)}</span>
                    </span>
                    {tender.work_description && (
                      <span className="tp-mrow-desc">{tender.work_description}</span>
                    )}
                    <span className="tp-mrow-meta">
                      {period && (
                        <span className={`tp-mrow-date${overdue ? ' is-overdue' : ''}`}>{breakAfterDash(period)}</span>
                      )}
                      {respName
                        ? <PersonName full={respName} className="tp-mrow-person" />
                        : <span className="tp-mrow-muted">Не назначен</span>}
                      {/* Подразделение ВОР на телефоне — только показ (правка — в
                          строке реестра на компьютере или в «ВОРах и РД»). */}
                      {divisionUi && isConstructionTender(tender) && VOR_DIVISION_LABEL[tender.vor_division] && (
                        <span className="tp-mrow-div" title="Подразделение ВОР">{VOR_DIVISION_LABEL[tender.vor_division]}</span>
                      )}
                      {isMaterialsView && tender.materials_priority && (
                        <span className={`mat-prio-chip prio-${tender.materials_priority}`}>
                          {MATERIALS_PRIORITY_LABEL[tender.materials_priority]}
                        </span>
                      )}
                      {supply?.positions > 0 ? (
                        <span title={`Расценено снабжением: ${supply.priced} из ${supply.positions} позиций`}>
                          Расценка {supply.priced}/{supply.positions}
                        </span>
                      ) : PRICING_STATUS[supply?.status] && (
                        <span className={`tp-mrow-pricing${PRICING_STATUS[supply.status].cls}`}>Расценка: {PRICING_STATUS[supply.status].text}</span>
                      )}
                      {supply?.changes?.length > 0 && <span className="tp-mrow-pricing is-warn">ВОР изменён</span>}
                      {kp?.total > 0 && (
                        <span
                          className={kp.proposalProvided === kp.total ? 'tp-mrow-kp-full' : undefined}
                          title={`КП предоставили ${kp.proposalProvided} из ${kp.total} участников`}
                        >
                          КП {kp.proposalProvided}/{kp.total}
                        </span>
                      )}
                    </span>
                  </Link>
                  <div className="tp-mrow-flags">
                    {tender.status && (
                      <span className={`status-badge ${getStatusBadgeClass(tender.status)} tp-mrow-status`}>
                        {tender.status}
                      </span>
                    )}
                    {renderRestartMark(tender, 'all')}
                    <TgPublishToggle tender={tender} canEdit={canToggleTgPublished} onToggle={handleToggleTgPublished} short />
                    <CompletionLetterToggle tender={tender} canEdit={canEditTenders} onToggle={handleToggleCompletionLetter} iconOnly />
                    {rowIsConstruction(tender) && (
                      <RdCheckToggle tender={tender} canEdit={canEditTenders} onToggle={handleToggleRdChecked} short />
                    )}
                    {renderDeptBadge(tender)}
                    {(tender.folder_path || canEditTenders) && (
                      <FolderPathCell
                        compact
                        value={tender.folder_path}
                        canEdit={canEditTenders}
                        onSave={(v) => handleSaveFolderPath(tender.id, v)}
                      />
                    )}
                    {/* Строка тендера на материалы ведёт в расценку; карточка основного тендера — отдельной ссылкой. */}
                    {isMaterialsView && canOpenTenderCard && (
                      <Link to={`/tenders/${tender.parent_tender_id || tender.id}`} className="tp-mrow-parent">
                        Тендер <span aria-hidden>›</span>
                      </Link>
                    )}
                    {isMaterialsView && renderSupplyAccessButton(tender)}
                  </div>
                </li>
              )
            })}
          </ul>
        )
      ) : (
      <div className="table-container">
        <table className={`data-table tenders-registry ${compactView ? 'data-table--compact' : ''}${uiWork ? ' tp-grid' : ''}`}>
          {isMaterialsView ? (
            <>
              {/* Ширины — в TendersRegistryPolish.css (.tp-mc-*): даты и суммы
                  целиком, описание и примечание забирают остаток. */}
              <colgroup>
                <col className="tp-mc-num" />
                <col className="tp-mc-object" />
                <col className="tp-mc-desc" />
                <col className="tp-mc-prio" />
                <col className="tp-mc-supply" />
                <col className="tp-mc-mainresp" />
                <col className="tp-mc-date" />
                <col className="tp-mc-date" />
                <col className="tp-mc-status" />
                {!matHideNotes && <col className="tp-mc-notes" />}
                <col className="tp-mc-actions" />
              </colgroup>
              <thead>
                <tr>
                  <th
                    className="sortable-th"
                    style={{ textAlign: 'center' }}
                    onClick={() => toggleSort('public_tender_number')}
                    title="Номер тендера. Кликните для сортировки"
                  >
                    №{sortIndicator('public_tender_number')}
                  </th>
                  <th>Объект</th>
                  <th>Описание работ</th>
                  <th
                    className="sortable-th"
                    onClick={() => toggleSort('materials_priority')}
                    title="Сортировать по приоритету: сначала высокий"
                  >
                    Приоритет{sortIndicator('materials_priority')}
                  </th>
                  <th>Ответственный<br />снабжение</th>
                  <th>Ответственный<br />по тендеру</th>
                  <th
                    className="sortable-th"
                    onClick={() => toggleSort('parent_tender_start_date')}
                    title="Срок из тендера основного строительства. Кликните для сортировки"
                  >
                    Срок проведения<br />тендерных процедур{sortIndicator('parent_tender_start_date')}
                  </th>
                  <th
                    className="sortable-th"
                    onClick={() => toggleSort('materials_proposal_deadline')}
                    title="Сортировать по сроку"
                  >
                    Срок предоставления<br />КП на материалы{sortIndicator('materials_proposal_deadline')}
                  </th>
                  <th>Статус</th>
                  {!matHideNotes && <th>Примечание</th>}
                  <th className="actions-column"><span className="ui-sr-only">Действия</span></th>
                </tr>
              </thead>
              {sortedTenders.length === 0 ? (
                <tbody>
                  <tr>
                    <td colSpan={matHideNotes ? 10 : 11} className="no-data">
                      {activeTab === 'deleted'
                        ? 'В корзине нет тендеров на материалы'
                        : activeTab === 'all'
                          ? 'Нет тендеров на материалы. Они создаются автоматически вместе с основным тендером, либо через «+ Добавить тендер».'
                          : `Нет тендеров на материалы со статусом «${activeTab}»`}
                    </td>
                  </tr>
                </tbody>
              ) : virtualMaterials ? (
                <VirtualTableBody viewport rowCount={sortedTenders.length} renderRow={(i) => cachedMaterialsRow(sortedTenders[i])}
                  colSpan={matHideNotes ? 10 : 11} rowHeight={96} />
              ) : (
                <tbody>{sortedTenders.map(renderMaterialsRow)}</tbody>
              )}
            </>
          ) : (
          <>
          {/* Сетка рабочего стиля — ширины в TendersRegistryPolish.css (.tp-c-*).
              Набор колонок повторяет условия шапки ниже. */}
          {uiWork && (
            <colgroup>
              <col className="tp-c-num" />
              {!denseRegistry && <col className="tp-c-kp" />}
              <col className="tp-c-object" />
              <col className="tp-c-desc" />
              <col className={isCompletedTab ? 'tp-c-winner' : 'tp-c-status'} />
              <col className="tp-c-period" />
              <col className="tp-c-resp" />
              {showVorColumn && <col className="tp-c-vor" />}
              <col className="tp-c-package" />
              {showPlanColumn && <col className="tp-c-plan" />}
              {showMatColumn && <col className="tp-c-mat" />}
              {!compactView && <col className="tp-c-summary" />}
              <col className="tp-c-actions" />
            </colgroup>
          )}
          <thead>
            <tr>
              <th
                className="sortable-th"
                style={{ width: '52px', textAlign: denseRegistry ? 'left' : 'center', cursor: 'pointer', userSelect: 'none' }}
                onClick={() => toggleSort('public_tender_number')}
                title="Номер тендера. Кликните для сортировки"
              >
                №{sortIndicator('public_tender_number')}
              </th>
              {/* Плотный реестр: раскрытие и счётчик участников — в колонке «№». */}
              {!denseRegistry && <th style={{ width: '36px' }}><span className="ui-sr-only">Участники и КП</span></th>}
              {uiWork
                ? <th style={{ minWidth: '160px' }} title="Наименование объекта">Объект</th>
                : <th style={{ minWidth: '160px' }}>Наименование<br />объекта</th>}
              <th
                style={{ minWidth: '140px', maxWidth: '220px' }}
                className={divisionFilterOn ? 'tp-th-filtered' : undefined}
              >
                {divisionUi ? (
                  <span className="tp-th-desc">
                    <span>Описание работ</span>
                    <VorDivisionFilter inHeader value={divisionFilter} onChange={setDivisionFilter} counts={divisionCounts} />
                  </span>
                ) : 'Описание работ'}
              </th>
              {!isCompletedTab && <th style={{ width: '100px' }}>Статус</th>}
              {isCompletedTab && <th style={{ width: '130px' }}>Победитель</th>}
              <th
                className="sortable-th"
                onClick={() => toggleSort('tender_start_date')}
                title="Срок проведения тендерных процедур. Кликните для сортировки"
                style={{ width: '150px' }}
              >
                {uiWork ? <>Срок тендерных<br />процедур</> : <>Срок проведения<br />тендерных процедур</>}{sortIndicator('tender_start_date')}
              </th>
              <th style={{ width: '130px' }}>Ответственный<br />по тендеру</th>
              {showVorColumn && (
                <th style={{ width: '90px' }}>ВОРы<br />и&nbsp;РД</th>
              )}
              <th style={{ width: '105px' }}>Тендерный<br />пакет</th>
              {showPlanColumn && (
                <th style={{ width: '95px' }}>План<br />затрат</th>
              )}
              {showMatColumn && (
                <th style={{ width: '105px' }}>Тендер<br />на&nbsp;материалы</th>
              )}
              {!compactView && <th style={{ width: '105px' }}>Сводная<br />КП</th>}
              <th className="actions-column" style={{ width: '72px' }}>Действия</th>
            </tr>
          </thead>
          {sortedTenders.length === 0 ? (
            <tbody>
                <tr>
                  <td colSpan={mainTableColSpan} className="no-data">
                    {activeTab === 'deleted'
                      ? 'В корзине нет тендеров'
                      : activeTab === 'all'
                        ? 'Нет тендеров. Добавьте первый тендер.'
                        : `Нет тендеров со статусом «${activeTab}»`}
                  </td>
                </tr>
            </tbody>
          ) : virtualMain ? (
            <VirtualTableBody viewport rowCount={sortedTenders.length} renderRow={(i) => cachedMainRow(sortedTenders[i])}
              colSpan={mainTableColSpan} rowHeight={84} />
          ) : (
            <tbody>{sortedTenders.map(renderMainRow)}</tbody>
          )}
          </>
          )}
        </table>
      </div>
      )}
      </>)}

      {/* task 435: «Документы раздела» — материалы, инструкция и сотрудники СТО
          в одном окне. Это НЕ вкладка реестра: рядом со статусами тендеров ей не
          место, там фильтры по списку. */}
      {showDocsMenu && !isMaterialsView && (
        <TenderDocsModal
          onClose={() => setShowDocsMenu(false)}
          departments={depts}
          initialTab={docsInitialTab || undefined}
          objects={objectsForDepartment(objects, 'construction')}
          canEditSiteContacts={isAdmin}
          canEditTemplates={isAdmin}
          initialSiteObjectId={docsSiteObjectId}
          canPreviewReminder={isAdmin}
          onOpenLetterTemplate={() => { setShowDocsMenu(false); setActiveTab('template') }}
          onOpenStorageStructure={() => { setShowDocsMenu(false); setShowStorageStructure(true) }}
          onOpenReminderPreview={() => { setShowDocsMenu(false); setReminderPreview(true) }}
        />
      )}

      {/* Вкладка шаблона письма */}
      {activeTab === 'template' && !isMaterialsView && (
        <div style={{ padding: '1.5rem' }}>
          <button
            type="button"
            className="tender-docs-back"
            onClick={() => setActiveTab('all')}
          >← К тендерам</button>
          <p className="letter-template-lead" style={{ fontSize: '0.8125rem', color: 'var(--text-tertiary)', marginBottom: '1rem' }}>
            {templateAdmin && (
              <>
                Шаблон письма для запроса КП — общий для всех сотрудников: после сохранения по нему формируются
                письма у каждого.{' '}
                {sharedTemplate.state === 'ready' && !sharedTemplate.text && (
                  <>Общий шаблон ещё не сохранён: сейчас у каждого сотрудника свой текст из его браузера, ниже — ваш.{' '}</>
                )}
              </>
            )}
            {templateView.mode === 'shared-view' && (
              <>Шаблон письма для запроса КП — общий для всех сотрудников, его меняет администратор.{' '}</>
            )}
            {templateView.mode === 'local' && <>Редактируйте шаблон письма для запроса КП.{' '}</>}
            {templateView.mode === 'shared-view'
              ? 'Переменные в фигурных скобках заменяются данными тендера:'
              : 'Используйте переменные в фигурных скобках — они будут заменены реальными данными тендера:'}
          </p>
          {templateAdmin && sharedTemplate.state === 'error' && (
            <p className="letter-template-error" role="alert" style={{ fontSize: '0.8125rem', color: 'var(--danger-color)', marginBottom: '1rem' }}>
              Не удалось прочитать общий шаблон{sharedTemplate.error ? `: ${sharedTemplate.error}` : ''}. Пока он не
              прочитан, править нельзя — иначе сохранённый текст был бы затёрт.{' '}
              <button
                type="button"
                onClick={loadSharedTemplate}
                style={{ padding: 0, border: 'none', background: 'none', color: 'inherit', font: 'inherit', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer' }}
              >Повторить</button>
            </p>
          )}

          <div style={{
            display: 'flex', flexWrap: 'wrap', gap: '0.375rem', marginBottom: '1rem'
          }}>
            {[
              ['{work_description}', 'Описание работ'],
              ['{object_name}', 'Название объекта'],
              ['{tender_number}', 'Номер тендера'],
              ['{start_date}', 'Дата начала'],
              ['{end_date}', 'Дата окончания'],
              ['{employee_name}', 'ФИО сотрудника'],
              ['{employee_position}', 'Должность'],
              ['{employee_phone}', 'Телефон сотрудника'],
              ['{tender_package_link}', 'Ссылка на тендерный пакет'],
              ['{site_contact}', 'Контакт площадки: ФИО и телефон по объекту и подразделению тендера (не назначен — руководитель строительства объекта)'],
            ].map(([variable, label]) => (
              <span
                key={variable}
                title={label}
                onClick={() => copyToClipboard(variable)}
                style={{
                  padding: '0.2rem 0.5rem',
                  fontSize: '0.75rem',
                  fontFamily: 'Consolas, Monaco, monospace',
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '3px',
                  color: 'var(--primary-color)',
                  cursor: 'pointer',
                }}
              >
                {variable}
              </span>
            ))}
          </div>
          <textarea
            className="letter-template-text"
            aria-label="Шаблон письма"
            value={templateText}
            onChange={(e) => handleTemplateInput(e.target.value)}
            readOnly={!templateEditable}
            disabled={!templateEditable}
            style={{
              width: '100%',
              minHeight: '400px',
              padding: '1rem',
              fontSize: '0.875rem',
              lineHeight: '1.6',
              fontFamily: 'inherit',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              background: 'var(--bg-tertiary)',
              color: 'var(--text-primary)',
              resize: 'vertical',
              boxSizing: 'border-box',
            }}
          />
          {templateError && (
            <p className="letter-template-error" role="alert" style={{ fontSize: '0.8125rem', color: 'var(--danger-color)', margin: '0.5rem 0 0' }}>
              {templateError}
            </p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.75rem', alignItems: 'center' }}>
            {(templateAdmin || (templateView.mode === 'local' && canEditTenders)) && (
              <>
                <button type="button" className="btn-primary" onClick={handleSaveTemplate} disabled={!templateEditable}>
                  {templateBusy ? 'Сохраняем…' : templateSaved ? 'Сохранено!' : templateAdmin ? 'Сохранить для всех' : 'Сохранить шаблон'}
                </button>
                <button type="button" className="btn-secondary" onClick={handleResetTemplate} disabled={!templateEditable}>
                  По умолчанию
                </button>
              </>
            )}
            {templateSaved && (
              <span className="letter-template-saved" style={{ fontSize: '0.8125rem', color: '#16a34a' }}>
                {templateAdmin ? 'Шаблон сохранён — теперь он у всех сотрудников' : 'Шаблон сохранён'}
              </span>
            )}
            {templateDirty && !templateBusy && (
              <>
                <span className="letter-template-dirty" style={{ fontSize: '0.8125rem', color: 'var(--text-tertiary)' }}>
                  Изменения не сохранены
                </span>
                <button
                  type="button"
                  className="letter-template-discard"
                  onClick={() => { setTemplateDraft(null); setTemplateError('') }}
                  style={{ padding: 0, border: 'none', background: 'none', color: 'var(--text-tertiary)', font: 'inherit', fontSize: '0.8125rem', textDecoration: 'underline', cursor: 'pointer' }}
                >отменить</button>
              </>
            )}
            {sharedTemplateOn && sharedTemplate.text && sharedTemplate.updatedAt && !templateDirty && !templateSaved && (
              <span className="letter-template-stamp" style={{ fontSize: '0.8125rem', color: 'var(--text-tertiary)' }}>
                Общий шаблон изменён {new Date(sharedTemplate.updatedAt).toLocaleDateString('ru-RU')}
              </span>
            )}
          </div>
        </div>
      )}

      {showModal && (
        <div className="modal-overlay">
          <div className={`modal${editingTender ? ' tender-edit-modal' : ''}`} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>
                {editingTender
                  ? 'Редактировать тендер'
                  : materialsParentTender
                    ? `Тендер на материалы для: ${materialsParentTender.objects?.name || ''}`
                    : isMaterialsView
                      ? 'Новый тендер на материалы'
                      : 'Добавить новый тендер'}
              </h3>
              <button
                className="modal-close"
                onClick={() => {
                  setShowModal(false)
                  setEditingTender(null)
                  setMaterialsParentTender(null)
                }}
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="form-grid">
                {/* Новый тендер — перезапуск прежнего (решение пользователя 19.11.2026): прежнему после создания — статус
                    «Перезапуск» и ссылка на этот, как в окне «Перезапуск». */}
                {!editingTender && !materialsParentTender && restartOnCreateUi && (
                  <div className="form-group full-width trs-create">
                    <label className="trs-create-toggle">
                      <input
                        type="checkbox"
                        checked={restartOn}
                        onChange={(e) => {
                          setRestartOn(e.target.checked)
                          if (!e.target.checked) setRestartSourceId('')
                        }}
                      />
                      Перезапуск тендера
                    </label>
                    {restartOn && (
                      <>
                        <FilterDropdown
                          label=""
                          searchable
                          searchPlaceholder="Номер, объект или описание"
                          allLabel="Выберите тендер, который перезапускается"
                          value={restartSourceId}
                          onChange={pickRestartSource}
                          options={restartSourceOptions}
                          className="trs-create-pick"
                        />
                        <small className="trs-create-hint">
                          У прежнего тендера будет статус «Перезапуск» и ссылка на этот, у нового — «перезапуск № …».
                          Пустые объект и описание работ возьмутся у прежнего.
                        </small>
                      </>
                    )}
                  </div>
                )}

                {editingTender && <div className="form-group full-width te-section-title">Основное</div>}

                {/* Направление нового тендера (08.12.2026): по умолчанию ОС, если оно выбрано в реестре, иначе первое
                    выбранное. От него — объекты, обязательность объекта и начальный статус. */}
                {!editingTender && !materialsParentTender && !isMaterialsView && (
                  <div className="form-group full-width">
                    <label htmlFor="tender-new-dept">Направление</label>
                    <select
                      id="tender-new-dept"
                      name="new_department"
                      value={newDeptDraft}
                      onChange={(e) => handleMoveDeptChange(e.target.value)}
                    >
                      {TENDER_DEPARTMENTS.map(d => (
                        <option key={d.key} value={d.key}>{d.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Раздел тендера — правит только администратор (utils/tenderMove.js); номер при переносе не меняется. */}
                {canMoveEditing && (
                  <div className="form-group full-width">
                    <label htmlFor="tender-move-dept">Раздел</label>
                    <select
                      id="tender-move-dept"
                      name="department"
                      value={deptDraft || moveFrom}
                      onChange={(e) => handleMoveDeptChange(e.target.value)}
                    >
                      {TENDER_DEPARTMENTS.map(d => (
                        <option key={d.key} value={d.key}>{d.label}</option>
                      ))}
                    </select>
                    {moveNotes({ from: moveFrom, to: moveTarget, hasMaterials: !!editingTender?.materials_tender }).map(note => (
                      <small key={note} className="tender-move-note" style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                        {note}
                      </small>
                    ))}
                  </div>
                )}

                <div className="form-group full-width">
                  <label>Наименование объекта {objectRequired ? '*' : ''}</label>
                  {allowCustomObject && !materialsParentTender ? (
                    <>
                      {/* Одно поле вместо списка: можно выбрать существующий объект
                          из подсказки или вписать своё название. Совпало с реестром —
                          привязываем к объекту, нет — сохраняем как текст в самом
                          тендере, в раздел «Объекты» такие названия не попадают. */}
                      <input
                        type="text"
                        name="object_name_input"
                        list="tender-object-names"
                        value={objectNameInput}
                        onChange={(e) => setObjectNameInput(e.target.value)}
                        placeholder="Выберите из списка или впишите своё"
                        autoComplete="off"
                      />
                      <datalist id="tender-object-names">
                        {formObjects.map(obj => <option key={obj.id} value={obj.name} />)}
                      </datalist>
                      <small style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                        {matchedObjectByName
                          ? `Совпало с объектом из реестра${objectDeptBadge(matchedObjectByName.status) ? ` · ${objectDeptBadge(matchedObjectByName.status)}` : ''}`
                          : objectNameInput.trim()
                            ? 'Новое наименование — сохранится только в этом тендере'
                            : 'Можно оставить пустым — например, для общехозяйственных закупок'}
                      </small>
                    </>
                  ) : (
                    <>
                      <select
                        name="object_id"
                        value={moveObjectDropped ? '' : formData.object_id}
                        onChange={handleInputChange}
                        required={objectRequired}
                        disabled={!!materialsParentTender || (!!moveTarget && !moveObjects)}
                      >
                        <option value="">{objectRequired ? 'Выберите объект' : 'Без привязки к объекту'}</option>
                        {(materialsParentTender && !objects.some(o => o.id === materialsParentTender.object_id)
                          ? [{ id: materialsParentTender.object_id, name: materialsParentTender.objects?.name || '—' }, ...objects]
                          : formObjects
                        ).map((obj) => (
                          <option key={obj.id} value={obj.id}>
                            {/* В смешанном списке (совместные / прочее) объекты ОС и ГО
                                бывают одноимёнными — помечаем отделом. */}
                            {formObjectDeptBadge && objectDeptBadge(obj.status)
                              ? `${obj.name} · ${objectDeptBadge(obj.status)}`
                              : obj.name}
                          </option>
                        ))}
                      </select>
                      {moveTarget && !moveObjects && (
                        <small style={{ color: moveObjectsError ? 'var(--danger-color)' : 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                          {moveObjectsError ? `Объекты не загрузились: ${moveObjectsError}` : 'Загружаю объекты реестра…'}
                        </small>
                      )}
                      {moveObjectDropped && (
                        <small style={{ color: 'var(--danger-color)', fontSize: '0.75rem' }}>
                          {`Объект «${moveObjectDroppedName}» не относится к разделу «${formDept.label}» — выберите объект этого раздела`}
                        </small>
                      )}
                      {materialsParentTender && (
                        <small style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                          Объект унаследован от родительского тендера на работы
                        </small>
                      )}
                      {!objectRequired && !materialsParentTender && (
                        <small style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                          Объект можно не указывать — например, для общехозяйственных закупок
                        </small>
                      )}
                    </>
                  )}
                </div>

                <div className="form-group full-width">
                  <label>Описание работ *</label>
                  <textarea
                    name="work_description"
                    value={formData.work_description}
                    onChange={handleInputChange}
                    required
                    rows="4"
                    placeholder="Опишите виды работ, которые будут проводиться..."
                  />
                </div>

                {editingTender && (
                  <div className="form-group full-width">
                    <label>Статус *</label>
                    <select
                      name="status"
                      value={formStatusValue}
                      onChange={handleInputChange}
                      required
                    >
                      {formStatusOptions.map((status) => (
                        <option key={status} value={status}>
                          {status}
                        </option>
                      ))}
                    </select>
                    {!isMaterialsView && !moveTarget && formStatusValue === TENDER_PROCEDURE_STATUS
                      && launchChecklistRequired(editingTender, TENDER_PROCEDURE_STATUS) && (
                      <small className="tender-move-note" style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                        После сохранения откроется чек-лист запуска: статус сменится, когда он будет закрыт.
                      </small>
                    )}
                  </div>
                )}

                {/* Дочерний тендер на материалы правится здесь же: раньше ради
                    статуса или ссылки приходилось уходить в отдельную вкладку.
                    Это та же запись в БД, что и на вкладке «Тендеры на материалы»,
                    поэтому правка сразу видна в обоих местах. */}
                {editingTender && editingTender.materials_tender && (
                  <>
                    <div className="form-group full-width te-section-title">Тендер на материалы</div>
                    <div className="form-group">
                      <label>Статус тендера на материалы</label>
                      <select
                        value={materialsStatusDraft}
                        onChange={(e) => setMaterialsStatusDraft(e.target.value)}
                      >
                        {materialsStatusOptions.map((status) => (
                          <option key={status} value={status}>{status}</option>
                        ))}
                      </select>
                    </div>
                    <div className="form-group">
                      <label>Ссылка на КП по материалам</label>
                      <input
                        type="url"
                        value={materialsLinkDraft}
                        onChange={(e) => setMaterialsLinkDraft(e.target.value)}
                        placeholder="https://drive.google.com/…"
                      />
                    </div>
                    <div className="form-group full-width">
                      <small style={{ color: 'var(--text-tertiary)' }}>
                        Оба поля относятся к дочернему тендеру на материалы — тому, что
                        виден в колонке «Тендер на материалы» и на вкладке «Тендеры на
                        материалы». Правка здесь меняет ту же запись.
                      </small>
                    </div>
                  </>
                )}

                {editingTender && <div className="form-group full-width te-section-title">Сроки</div>}

                <div className="form-group">
                  <label>Дата начала работ</label>
                  <input
                    type="date"
                    name="start_date"
                    value={formData.start_date}
                    onChange={handleInputChange}
                    min="2020-01-01"
                    max="9999-12-31"
                  />
                </div>

                <div className="form-group">
                  <label>Дата окончания работ</label>
                  <input
                    type="date"
                    name="end_date"
                    value={formData.end_date}
                    onChange={handleInputChange}
                    min={formData.start_date || '2020-01-01'}
                    max="9999-12-31"
                  />
                </div>

                {/* Сроки тендерных процедур задаются только у тендеров основного
                    строительства; тендер на материалы показывает их из основного. */}
                {!(isMaterialsView || materialsParentTender || editingTender?.tender_type === 'materials') && (
                <>
                <div className="form-group">
                  <label>Тендерная процедура: начало</label>
                  <input
                    type="date"
                    name="tender_start_date"
                    value={formData.tender_start_date}
                    onChange={handleInputChange}
                    min="2020-01-01"
                    max="9999-12-31"
                  />
                </div>

                <div className="form-group">
                  <label>Тендерная процедура: окончание</label>
                  <input
                    type="date"
                    name="tender_end_date"
                    value={formData.tender_end_date}
                    onChange={handleInputChange}
                    min={formData.tender_start_date || '2020-01-01'}
                    max="9999-12-31"
                  />
                </div>
                </>
                )}

                {/* Новый основной тендер ОС: экономист ОСП объекта подставляется сам («Планы затрат» →
                    «Документы»), его можно сменить здесь и потом. В правке это поле — ниже, среди ссылок. */}
                {costPlanAutofill && (
                  <div className="form-group full-width">
                    <label htmlFor="tender-cost-plan-responsible">Ответственный за план затрат</label>
                    <select
                      id="tender-cost-plan-responsible"
                      name="cost_plan_responsible_id"
                      value={formData.cost_plan_responsible_id}
                      onChange={(e) => { setCostPlanTouched(true); handleInputChange(e) }}
                    >
                      <option value="">— не назначен —</option>
                      {responsibleContacts.map((contact) => (
                        <option key={contact.id} value={contact.id}>
                          {contact.full_name}{contact.position ? ` — ${contact.position}` : ''}
                        </option>
                      ))}
                    </select>
                    {formData.object_id && costPlanEconomists && (
                      <small className="tender-cost-plan-hint" style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                        {objectEconomistId
                          ? (formData.cost_plan_responsible_id === objectEconomistId
                            ? 'Экономист ОСП объекта — подставлен сам, можно сменить'
                            : 'Выбран не экономист ОСП объекта')
                          : 'У объекта нет экономиста ОСП — его назначает администратор в «Планах затрат» → «Документы»'}
                      </small>
                    )}
                  </div>
                )}

                {editingTender && (
                  <>
                    <div className="form-group">
                      <label>Подготовка ВОР: начало</label>
                      {/* Начало подготовки ВОР — дата создания тендера, не вводится. */}
                      <input
                        type="date"
                        value={vorStartDate(editingTender) || ''}
                        disabled
                        title="Дата создания тендера"
                      />
                    </div>

                    <div className="form-group">
                      <label>Подготовка ВОР: окончание</label>
                      <input
                        type="date"
                        name="vor_end_date"
                        value={formData.vor_end_date}
                        onChange={handleInputChange}
                        min={vorStartDate(editingTender) || '2020-01-01'}
                        max="9999-12-31"
                      />
                    </div>

                    <div className="form-group full-width te-section-title">Ответственные и ссылки</div>

                    <div className="form-group full-width te-half">
                      <label>Ссылка на тендерный пакет</label>
                      <input
                        type="url"
                        name="tender_package_link"
                        value={formData.tender_package_link}
                        onChange={handleInputChange}
                        placeholder="https://example.com/tender-package.pdf"
                      />
                    </div>

                    <div className="form-group full-width te-half">
                      <label>Ответственный сотрудник</label>
                      <select
                        name="responsible_contact_id"
                        value={formData.responsible_contact_id}
                        onChange={handleInputChange}
                      >
                        <option value="">— не назначен —</option>
                        {getResponsibleOptions(formData.responsible_contact_id).map((contact) => (
                          <option key={contact.id} value={contact.id}>
                            {contact.full_name}{contact.position ? ` — ${contact.position}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="form-group full-width te-half">
                      <label>План затрат — ссылка</label>
                      <input
                        type="url"
                        name="cost_plan_link"
                        value={formData.cost_plan_link}
                        onChange={handleInputChange}
                        placeholder="https://drive.google.com/... или https://disk.yandex.ru/..."
                      />
                    </div>

                    <div className="form-group full-width te-half">
                      <label>Ответственный за план затрат</label>
                      <select
                        name="cost_plan_responsible_id"
                        value={formData.cost_plan_responsible_id}
                        onChange={handleInputChange}
                      >
                        <option value="">— не назначен —</option>
                        {responsibleContacts.map((contact) => (
                          <option key={contact.id} value={contact.id}>
                            {contact.full_name}{contact.position ? ` — ${contact.position}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="form-group full-width te-half">
                      <label>ВОРы и РД — ссылка на диск</label>
                      <input
                        type="url"
                        name="vor_link"
                        value={formData.vor_link}
                        onChange={handleInputChange}
                        placeholder="https://drive.google.com/... или https://disk.yandex.ru/..."
                      />
                    </div>

                    <div className="form-group full-width te-half">
                      <label>Ответственный СТО (ВОРы и РД)</label>
                      {/* Только сотрудники сметно-технического отдела из реестра
                          «Администрирование» (миграция 20260922). */}
                      <select
                        value={vorStoDraft}
                        onChange={(e) => setVorStoDraft(e.target.value)}
                      >
                        <option value="">
                          {!vorStoDraft && editingTender?.vor_responsible?.full_name
                            ? `— не назначен (было: ${editingTender.vor_responsible.full_name}) —`
                            : '— не назначен —'}
                        </option>
                        {stoLoadError && <option value="" disabled>{stoLoadError}</option>}
                        {!stoLoadError && stoEmployees.length === 0 && (
                          <option value="" disabled>Нет сотрудников с ролью СТО</option>
                        )}
                        {stoEmployees.map((emp) => (
                          <option key={emp.user_id} value={emp.user_id}>{emp.display_name}</option>
                        ))}
                      </select>
                    </div>

                    <div className="form-group full-width">
                      <label>Сводная КП — ссылка</label>
                      <input
                        type="url"
                        name="summary_proposal_link"
                        value={formData.summary_proposal_link}
                        onChange={handleInputChange}
                        placeholder="https://drive.google.com/... или https://disk.yandex.ru/..."
                      />
                    </div>
                  </>
                )}

                {/* Руководителю строительства в ОС примечание — только для чтения: в новом тендере поля нет,
                    в правке оно не меняется (и в запись формы не идёт). */}
                {(formNotes.editable || (editingTender && formNotes.visible)) && (
                <div className="form-group full-width">
                  <label>Примечание</label>
                  <textarea
                    name="notes"
                    value={formData.notes}
                    onChange={handleInputChange}
                    rows={3}
                    readOnly={!formNotes.editable}
                    disabled={!formNotes.editable}
                    title={formNotes.editable ? undefined : 'Только для чтения'}
                    placeholder={formNotes.editable ? 'Свободные заметки по тендеру: ход переговоров, особые условия, риски и т.п.' : 'Примечание не заполнено'}
                  />
                </div>
                )}
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setShowModal(false)
                    setEditingTender(null)
                  }}
                >
                  Отмена
                </button>
                {editingTender && formData.responsible_contact_id && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={async () => {
                      const selectedObject = objects.find(obj => obj.id === formData.object_id)
                      const objectName = selectedObject?.name || '[Объект не указан]'
                      const selectedContact = responsibleContacts.find(c => c.id === formData.responsible_contact_id)
                      // Подразделения в форме нет (оно правится плашкой в реестре) — берём у
                      // редактируемого тендера; объект — из формы.
                      const [site, template] = await Promise.all([
                        resolveSiteContact({
                          ...editingTender, ...formData, objects: selectedObject || editingTender?.objects,
                        }),
                        currentLetterTemplate(formDeptKey),
                      ])
                      // Номера в форме нет — он присваивается базой, берём из редактируемого тендера.
                      const letter = generateRequestLetter(
                        { ...formData, public_tender_number: editingTender?.public_tender_number },
                        objectName,
                        selectedContact,
                        site.text,
                        template,
                      )
                      setGeneratedLetter(letter)
                      setLetterNotice(site.notice)
                      setLetterDept(formDeptKey)
                      setShowLetterModal(true)
                    }}
                    title="Сгенерировать письмо для подрядчиков"
                  >
                    Письмо подрядчикам
                  </button>
                )}
                <button type="submit" className="btn-primary" disabled={submitting}>
                  {editingTender ? 'Сохранить' : 'Добавить'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showAddCounterpartyModal && (() => {
        const currentTenderCounterparties = tenderCounterparties[selectedTenderForCounterparty] || []
        const uniqueWorkTypes = [...new Set(
          counterparties
            .flatMap(c => (c.work_type || '').split(',').map(wt => wt.trim()))
            .filter(wt => wt !== '')
        )].sort((a, b) => a.localeCompare(b, 'ru'))

        // Уже добавленных к тендеру НЕ прячем — показываем с пометкой «уже в тендере»
        // (иначе кажется, что контрагент «не находится» в списке).
        const addedIds = new Set(currentTenderCounterparties.map(tc => tc.counterparty_id))

        const availableCounterparties = counterparties.filter(cp => {
          // Фильтр по виду работ
          if (counterpartyWorkTypeFilter) {
            const types = (cp.work_type || '').split(',').map(wt => wt.trim())
            if (!types.includes(counterpartyWorkTypeFilter)) return false
          }

          // Поиск (task 415: без категории ОС/ОГ — по названию/виду работ/ИНН)
          if (counterpartySearchQuery.trim()) {
            const query = counterpartySearchQuery.toLowerCase()
            return (
              (cp.name && cp.name.toLowerCase().includes(query)) ||
              (cp.work_type && cp.work_type.toLowerCase().includes(query)) ||
              (cp.inn && cp.inn.toLowerCase().includes(query))
            )
          }

          return true
        })

        // Уже добавленные показываются, но не выбираются — «выбрать все» и счётчик
        // работают только по доступным для добавления.
        const selectableCounterparties = availableCounterparties.filter(cp => !addedIds.has(cp.id))

        return (
          <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '900px', maxHeight: '85vh' }}>
              <div className="modal-header">
                <h3>Выбрать контрагентов для добавления к тендеру</h3>
                <button
                  className="modal-close"
                  onClick={() => {
                    setShowAddCounterpartyModal(false)
                    setCounterpartySearchQuery('')
                    setCounterpartyWorkTypeFilter('')
                    setSelectedCounterpartyIds([])
                  }}
                >
                  ×
                </button>
              </div>

              <div style={{ padding: '1.5rem' }}>
                {/* Поиск и фильтры */}
                <div style={{ marginBottom: '1rem' }}>
                  <input
                    type="text"
                    placeholder="🔍 Поиск по названию, виду работ, ИНН..."
                    value={counterpartySearchQuery}
                    onChange={(e) => setCounterpartySearchQuery(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '0.75rem 1rem',
                      fontSize: '1rem',
                      border: '1px solid var(--border-color)',
                      borderRadius: '6px',
                      backgroundColor: 'var(--bg-color)',
                      color: 'var(--text-color)',
                      marginBottom: '0.75rem'
                    }}
                  />

                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {uniqueWorkTypes.length > 0 && (
                      <FilterDropdown
                        label="Вид работ"
                        value={counterpartyWorkTypeFilter}
                        onChange={(v) => setCounterpartyWorkTypeFilter(v)}
                        options={[
                          { value: '', label: 'Все виды работ' },
                          ...uniqueWorkTypes.map(wt => ({ value: wt, label: wt })),
                        ]}
                        searchable
                        searchPlaceholder="Поиск вида работ…"
                        allLabel="Все виды работ"
                      />
                    )}
                  </div>

                  {/* Сколько строк скрыто фильтром — иначе непонятно, почему нужной
                      компании нет в списке. Рядом — сброс в один клик. */}
                  {(counterpartySearchQuery.trim() || counterpartyWorkTypeFilter) && (
                    <div style={{
                      marginTop: '0.5rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.75rem',
                      fontSize: '0.8125rem',
                      color: 'var(--text-secondary)'
                    }}>
                      <span>Показано {availableCounterparties.length} из {counterparties.length}</span>
                      <button
                        className="btn-secondary"
                        onClick={() => {
                          setCounterpartySearchQuery('')
                          setCounterpartyWorkTypeFilter('')
                        }}
                      >
                        Сбросить фильтры
                      </button>
                    </div>
                  )}
                </div>

                {/* Таблица контрагентов */}
                {counterpartiesState === 'loading' || counterpartiesState === 'idle' ? (
                  <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                    Загрузка контрагентов…
                  </p>
                ) : counterpartiesState === 'error' ? (
                  <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                    Не удалось загрузить контрагентов. Закройте окно и откройте его снова.
                  </p>
                ) : counterparties.length === 0 ? (
                  <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                    Нет активных контрагентов
                  </p>
                ) : availableCounterparties.length === 0 ? (
                  <div style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                    <p>Контрагенты не найдены по заданным критериям</p>
                    <p style={{ fontSize: '0.8125rem' }}>
                      Всего активных контрагентов: {counterparties.length}
                    </p>
                    <button
                      className="btn-secondary"
                      onClick={() => {
                        setCounterpartySearchQuery('')
                        setCounterpartyWorkTypeFilter('')
                      }}
                    >
                      Показать всех
                    </button>
                  </div>
                ) : (
                  <>
                    <div style={{
                      maxHeight: '400px',
                      overflowY: 'auto',
                      border: '1px solid var(--border-color)',
                      borderRadius: '8px',
                      marginBottom: '1rem'
                    }}>
                      <table className="data-table" style={{ margin: 0 }}>
                        <thead>
                          <tr>
                            <th style={{
                              width: '50px',
                              position: 'sticky',
                              top: 0,
                              backgroundColor: 'var(--card-bg)',
                              backdropFilter: 'blur(10px)',
                              zIndex: 11,
                              borderBottom: '2px solid var(--border-color)',
                              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
                              padding: '0.75rem'
                            }}>
                              <input
                                type="checkbox"
                                checked={selectableCounterparties.length > 0 && selectedCounterpartyIds.length === selectableCounterparties.length}
                                disabled={selectableCounterparties.length === 0}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedCounterpartyIds(selectableCounterparties.map(cp => cp.id))
                                  } else {
                                    setSelectedCounterpartyIds([])
                                  }
                                }}
                                style={{ cursor: 'pointer' }}
                              />
                            </th>
                            <th style={{
                              position: 'sticky',
                              top: 0,
                              backgroundColor: 'var(--card-bg)',
                              backdropFilter: 'blur(10px)',
                              zIndex: 11,
                              borderBottom: '2px solid var(--border-color)',
                              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
                              padding: '0.75rem'
                            }}>Наименование</th>
                            <th style={{
                              position: 'sticky',
                              top: 0,
                              backgroundColor: 'var(--card-bg)',
                              zIndex: 11,
                              borderBottom: '2px solid var(--border-color)',
                              padding: '0.75rem'
                            }}>Вид работ</th>
                          </tr>
                        </thead>
                        <tbody>
                          {availableCounterparties.map((counterparty) => {
                            const isAdded = addedIds.has(counterparty.id)
                            return (
                            <tr
                              key={counterparty.id}
                              style={{
                                cursor: isAdded ? 'default' : 'pointer',
                                opacity: isAdded ? 0.55 : 1,
                                backgroundColor: !isAdded && selectedCounterpartyIds.includes(counterparty.id) ? 'var(--hover-bg, #f0f9ff)' : ''
                              }}
                              onClick={() => { if (!isAdded) handleToggleCounterpartySelection(counterparty.id) }}
                              onMouseEnter={(e) => {
                                if (!isAdded && !selectedCounterpartyIds.includes(counterparty.id)) {
                                  e.currentTarget.style.backgroundColor = 'var(--hover-bg, #f9fafb)'
                                }
                              }}
                              onMouseLeave={(e) => {
                                if (!isAdded && !selectedCounterpartyIds.includes(counterparty.id)) {
                                  e.currentTarget.style.backgroundColor = ''
                                }
                              }}
                            >
                              <td onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={!isAdded && selectedCounterpartyIds.includes(counterparty.id)}
                                  disabled={isAdded}
                                  onChange={() => { if (!isAdded) handleToggleCounterpartySelection(counterparty.id) }}
                                  style={{ cursor: isAdded ? 'default' : 'pointer' }}
                                />
                              </td>
                              <td style={{ fontWeight: 500 }}>
                                {counterparty.name}
                                {isAdded && (
                                  <span style={{
                                    marginLeft: '0.5rem',
                                    padding: '0.0625rem 0.4375rem',
                                    fontSize: '0.6875rem',
                                    fontWeight: 600,
                                    color: 'var(--text-tertiary)',
                                    background: 'var(--bg-tertiary)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: '999px',
                                    whiteSpace: 'nowrap'
                                  }}>уже в тендере</span>
                                )}
                              </td>
                              <td>
                                {counterparty.work_type ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                                    {counterparty.work_type.split(',').map((wt, i) => (
                                      <span key={i} style={{
                                        display: 'block',
                                        padding: '0.1rem 0.35rem',
                                        fontSize: '0.75rem',
                                        background: 'var(--bg-tertiary)',
                                        borderRadius: '3px',
                                        borderLeft: '2px solid var(--primary-color)',
                                        color: 'var(--text-secondary)',
                                      }}>{wt.trim()}</span>
                                    ))}
                                  </div>
                                ) : '-'}
                              </td>
                            </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                        {selectedCounterpartyIds.length > 0 && (
                          <span>Выбрано: <strong>{selectedCounterpartyIds.length}</strong></span>
                        )}
                      </div>
                      <button
                        onClick={handleAddCounterpartiesToTender}
                        disabled={selectedCounterpartyIds.length === 0}
                        style={{
                          backgroundColor: selectedCounterpartyIds.length > 0 ? 'var(--primary-color)' : '#9ca3af',
                          color: 'white',
                          border: 'none',
                          borderRadius: '8px',
                          padding: '0.75rem 2rem',
                          cursor: selectedCounterpartyIds.length > 0 ? 'pointer' : 'not-allowed',
                          fontSize: '1rem',
                          fontWeight: '600',
                          transition: 'all 0.2s',
                          boxShadow: selectedCounterpartyIds.length > 0 ? '0 4px 6px rgba(0, 0, 0, 0.1)' : 'none'
                        }}
                        onMouseEnter={(e) => {
                          if (selectedCounterpartyIds.length > 0) {
                            e.target.style.transform = 'scale(1.05)'
                            e.target.style.boxShadow = '0 6px 8px rgba(0, 0, 0, 0.15)'
                          }
                        }}
                        onMouseLeave={(e) => {
                          e.target.style.transform = 'scale(1)'
                          if (selectedCounterpartyIds.length > 0) {
                            e.target.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)'
                          }
                        }}
                      >
                        ✓ Добавить выбранных ({selectedCounterpartyIds.length})
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )
      })()}

      {/* Чек-лист запуска тендерной процедуры: без него тендер ОС в «Идет тендерную процедуру» не переходит. */}
      {launchChecklistFor && (
        <TenderLaunchChecklist
          key={launchChecklistFor.id}
          tender={launchChecklistFor}
          onConfirm={handleConfirmLaunchChecklist}
          onCancel={() => setLaunchChecklistFor(null)}
        />
      )}

      {/* Модальное окно выбора победителя */}
      {restartFor && (
        <TenderRestartDialog
          tender={restartFor}
          tenders={tenders}
          onSave={handleSaveRestart}
          onCancel={() => setRestartFor(null)}
        />
      )}

      {showWinnerModal && tenderForWinnerSelection && (() => {
        const tenderCps = tenderCounterparties[tenderForWinnerSelection.id] || []
        // Основное строительство: победитель и подписанное понятийное соглашение обязательны (см. utils/tenderConceptAgreement.js).
        const conceptStep = completionNeedsConcept(tenderForWinnerSelection)
        const blockers = conceptStep
          ? completionBlockers({ winnersCount: selectedWinners.length, signedCount: conceptSignedCount })
          : []

        return (
          <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '600px' }}>
              <div className="modal-header">
                <h3>{conceptStep ? 'Завершение тендера' : 'Выбор победителей тендера'}</h3>
                <button
                  className="modal-close"
                  onClick={() => {
                    setShowWinnerModal(false)
                    setTenderForWinnerSelection(null)
                    setSelectedWinners([])
                  }}
                >
                  ×
                </button>
              </div>

              <div style={{ padding: '1.5rem' }}>
                <div style={{ marginBottom: '1.5rem' }}>
                  <p style={{ color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
                    <strong>Объект:</strong> {tenderForWinnerSelection.objects?.name || '-'}
                  </p>
                  <p style={{ color: 'var(--text-secondary)' }}>
                    <strong>Описание работ:</strong> {tenderForWinnerSelection.work_description}
                  </p>
                </div>

                {tenderCps.length === 0 ? (
                  <div style={{
                    textAlign: 'center',
                    padding: '2rem',
                    color: 'var(--text-secondary)',
                    backgroundColor: 'var(--bg-tertiary)',
                    borderRadius: '8px'
                  }}>
                    <p style={{ marginBottom: '1rem' }}>К этому тендеру не добавлены контрагенты.</p>
                    <p>{conceptStep
                      ? 'Выберите победителя из базы контрагентов или добавьте его вручную.'
                      : 'Вы можете завершить тендер без победителя или сначала добавить контрагентов.'}</p>
                  </div>
                ) : (
                  <>
                    <p style={{ color: 'var(--text-secondary)', marginBottom: '1rem', fontWeight: '500' }}>
                      Выберите победителей тендера (можно несколько — при разделении по корпусам/системам):
                    </p>
                    <div style={{
                      maxHeight: '320px',
                      overflowY: 'auto',
                      border: '1px solid var(--border-color)',
                      borderRadius: '8px'
                    }}>
                      {tenderCps.map((tc) => {
                        const selected = isWinnerSelected(tc.counterparty_id)
                        return (
                          <div
                            key={tc.id}
                            onClick={() => toggleWinner(tc.counterparty_id)}
                            style={{
                              padding: '1rem',
                              cursor: 'pointer',
                              borderBottom: '1px solid var(--border-color)',
                              backgroundColor: selected ? 'color-mix(in srgb, var(--primary-color) 12%, transparent)' : 'transparent',
                              color: 'var(--text-primary)',
                              transition: 'background 0.15s',
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: '1rem'
                            }}
                            onMouseEnter={(e) => {
                              if (!selected) e.currentTarget.style.backgroundColor = 'var(--hover-bg)'
                            }}
                            onMouseLeave={(e) => {
                              if (!selected) e.currentTarget.style.backgroundColor = 'transparent'
                            }}
                          >
                            <div style={{
                              width: '20px',
                              height: '20px',
                              borderRadius: '4px',
                              border: selected ? '2px solid var(--primary-color)' : '2px solid var(--border-color)',
                              background: selected ? 'var(--primary-color)' : 'transparent',
                              color: 'white',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                              marginTop: '0.125rem',
                              fontSize: '0.75rem',
                              lineHeight: 1
                            }}>
                              {selected && '✓'}
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: '600', marginBottom: '0.25rem' }}>
                                {tc.counterparties?.name}
                                <BlacklistMark status={tc.counterparties?.status} />
                              </div>
                              {tc.counterparties?.work_type && (
                                <div style={{ fontSize: '0.875rem', opacity: 0.7 }}>
                                  {tc.counterparties.work_type}
                                </div>
                              )}
                              <div
                                className={`tc-st-${participantStatusKey(tc.status)}`}
                                style={{
                                  fontSize: '0.75rem',
                                  marginTop: '0.25rem',
                                  padding: '0.25rem 0.5rem',
                                  borderRadius: '4px',
                                  display: 'inline-block',
                                  backgroundColor: 'var(--bg-tertiary)',
                                  color: 'var(--tc-color)'
                                }}
                              >
                                {getCounterpartyStatusLabel(participantStatusKey(tc.status))}
                              </div>
                              {selected && (
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ marginTop: '0.625rem' }}
                                >
                                  <input
                                    type="text"
                                    value={getWinnerScope(tc.counterparty_id)}
                                    onChange={(e) => setWinnerScope(tc.counterparty_id, e.target.value)}
                                    placeholder="Корпус / система (необязательно)"
                                    style={{
                                      width: '100%',
                                      padding: '0.375rem 0.5rem',
                                      fontSize: '0.8125rem',
                                      border: '1px solid var(--border-color)',
                                      borderRadius: '4px',
                                      background: 'var(--bg-secondary)',
                                      color: 'var(--text-primary)',
                                      fontFamily: 'inherit',
                                      boxSizing: 'border-box'
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                    {selectedWinners.length > 0 && !conceptStep && (
                      <p style={{ marginTop: '0.75rem', fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                        Выбрано победителей: <strong>{selectedWinners.length}</strong>. На каждого будет создан проект договора.
                      </p>
                    )}
                  </>
                )}

                {conceptStep && (
                  <>
                    <WinnerFromBase
                      selected={selectedWinners}
                      participantIds={new Set(tenderCps.map(tc => tc.counterparty_id))}
                      tenderLabel={tenderForWinnerSelection.public_tender_number ? `№ ${tenderForWinnerSelection.public_tender_number}` : ''}
                      onAdd={(winner) => setSelectedWinners(prev => (
                        prev.some(w => w.counterparty_id === winner.counterparty_id) ? prev : [...prev, winner]
                      ))}
                      onRemove={toggleWinner}
                      onScope={setWinnerScope}
                    />
                    {selectedWinners.length > 1 && (
                      <p className="wfb-hint">Победителей: {selectedWinners.length}. Загрузите соглашение с каждым из них.</p>
                    )}
                    <ConceptAgreementStep tenderId={tenderForWinnerSelection.id} onSignedChange={setConceptSignedCount} />
                    {blockers.length > 0 && <p className="cas-blockers">Чтобы завершить тендер: {blockers.join(', ')}.</p>}
                  </>
                )}

                <div style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: '1rem',
                  marginTop: '1.5rem',
                  paddingTop: '1.5rem',
                  borderTop: '1px solid var(--border-color)'
                }}>
                  <button
                    className="btn-secondary"
                    onClick={() => {
                      setShowWinnerModal(false)
                      setTenderForWinnerSelection(null)
                      setSelectedWinners([])
                    }}
                  >
                    Отмена
                  </button>
                  <button
                    className="btn-primary"
                    onClick={handleConfirmWinner}
                    disabled={blockers.length > 0}
                  >
                    {conceptStep
                      ? 'Завершить тендер'
                      : selectedWinners.length > 0 ? 'Завершить с победителями' : 'Завершить без победителя'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Вторничное напоминание об обзвоне объектов по тендерам, которые ждут
          результата. Только на списках основных тендеров: у тендеров на
          материалы своя шкала статусов, «Подведения итогов» там нет. */}
      {/* Отметка «закрыто на неделю» — прежняя, ОС: окно одно на весь реестр. */}
      <TenderCallReminder
        tenders={tenders}
        department="construction"
        enabled={!isMaterialsView && canEditTenders}
        forceOpen={reminderPreview}
        onCloseForced={() => setReminderPreview(false)}
      />

      {/* Справочник сотрудников сметно-технического отдела */}

      {/* Справочник: как раскладывать документы по папкам в хранилище */}
      {showStorageStructure && (
        <DocStorageStructureModal
          structure={TENDERS_STRUCTURE}
          rootPath={rootFolderPath}
          onClose={() => setShowStorageStructure(false)}
        />
      )}

      {/* «ВОРы и РД»: РД в PDF с шифрами и ведомости объёмов работ */}
      {vorDocsModalTenderId && (
        <VorRdModal
          tenderId={vorDocsModalTenderId}
          canEdit={canEditTenders}
          onClose={() => setVorDocsModalTenderId(null)}
          onChange={() => refreshVorDocCount(vorDocsModalTenderId)}
        />
      )}

      {/* task 397: документы «Тендерный пакет» */}
      {packageDocsModalTenderId && (
        <VorDocsModal
          tenderId={packageDocsModalTenderId}
          title="Документы тендерного пакета"
          category="tender_package"
          onClose={() => setPackageDocsModalTenderId(null)}
          onChange={() => refreshPackageDocCount(packageDocsModalTenderId)}
        />
      )}

      {showLetterModal && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '700px', maxHeight: '90vh' }}>
            <div className="modal-header">
              <h3>📧 Шаблон письма для запроса КП</h3>
              <button
                className="modal-close"
                onClick={() => {
                  setShowLetterModal(false)
                  setLetterCopied(false)
                }}
              >
                ×
              </button>
            </div>

            <div style={{ padding: '1.5rem' }}>
              <p style={{
                color: 'var(--text-secondary)',
                marginBottom: '1rem',
                fontSize: '0.9rem'
              }}>
                Тендер успешно создан! Ниже готовое письмо для отправки контрагентам:
              </p>

              {letterNotice && (
                <div
                  className={`letter-site-notice is-${letterNotice.level}`}
                  role={letterNotice.level === 'error' ? 'alert' : 'status'}
                  style={{
                    marginBottom: '1rem',
                    padding: '0.6rem 0.85rem',
                    borderLeft: `3px solid var(${letterNotice.level === 'error' ? '--danger-color' : '--warning-color'})`,
                    borderRadius: '0 8px 8px 0',
                    background: `var(${letterNotice.level === 'error' ? '--danger-light' : '--warning-light'})`,
                    color: letterNotice.level === 'error' ? 'var(--danger-color)' : 'var(--text-primary)',
                    fontSize: '0.875rem',
                    lineHeight: 1.5,
                  }}
                >
                  {letterNotice.text}
                  {/* Из формы тендера не предлагаем: окно «Документов» открылось бы под формой. */}
                  {isAdmin && !showModal && letterNotice.objectId && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="letter-site-notice-open"
                        onClick={() => {
                          setShowLetterModal(false)
                          setLetterCopied(false)
                          setDocsInitialTab('site')
                          setDocsSiteObjectId(letterNotice.objectId)
                          setShowDocsMenu(true)
                        }}
                        style={{
                          padding: 0, border: 'none', background: 'none', color: 'inherit',
                          font: 'inherit', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer',
                        }}
                      >Назначить в «Контакт площадки»</button>
                    </>
                  )}
                </div>
              )}

              <div style={{
                backgroundColor: 'var(--bg-tertiary)',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '1.5rem',
                maxHeight: '400px',
                overflowY: 'auto',
                whiteSpace: 'pre-wrap',
                fontFamily: 'inherit',
                fontSize: '0.9rem',
                lineHeight: '1.6',
                color: 'var(--text-primary)'
              }}>
                {generatedLetter}
              </div>

              <div style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '1rem',
                marginTop: '1.5rem',
                paddingTop: '1rem',
                borderTop: '1px solid var(--border-color)'
              }}>
                {letterDpShown && letterDp.error && (
                  <span className="letter-dp-error" role="alert" style={{
                    marginRight: 'auto',
                    alignSelf: 'center',
                    color: 'var(--danger-color)',
                    fontSize: '0.8125rem',
                    lineHeight: 1.4,
                  }}>
                    Не удалось скачать ДП: {letterDp.error}.{' '}
                    <a href={letterDp.link} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', fontWeight: 600 }}>
                      Открыть документ
                    </a>
                  </span>
                )}
                {letterDpShown ? (
                  <button
                    type="button"
                    className="btn-secondary letter-dp-btn"
                    onClick={handleDownloadDp}
                    disabled={!letterDpReady || letterDp.busy}
                    title={letterDpTitle}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      opacity: !letterDpReady || letterDp.busy ? 0.6 : undefined,
                      cursor: !letterDpReady ? 'not-allowed' : letterDp.busy ? 'progress' : undefined,
                    }}
                  >
                    <IconDownload size={15} />
                    {letterDp.busy ? 'Скачиваем…' : 'Скачать ДП'}
                  </button>
                ) : (
                  <button
                    className="btn-secondary"
                    onClick={() => {
                      setShowLetterModal(false)
                      setLetterCopied(false)
                    }}
                  >
                    Закрыть
                  </button>
                )}
                <button
                  className="btn-primary"
                  onClick={handleCopyLetter}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    backgroundColor: letterCopied ? '#16a34a' : undefined
                  }}
                >
                  {letterCopied ? '✓ Скопировано!' : '📋 Копировать письмо'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Хронология правок примечания — участника или самого тендера. Только
          чтение; закрывается крестиком/«Закрыть». */}
      {notesHistoryFor && (
        <div className="modal-overlay">
          <div className="modal tc-notes-history-modal">
            <div className="modal-header">
              <div>
                <h3>{notesHistoryFor.scope === 'tender' ? 'История примечания по тендеру' : 'История примечания'}</h3>
                <p className="tc-notes-history-sub">{notesHistoryFor.title}</p>
              </div>
              <button className="modal-close" onClick={() => setNotesHistoryFor(null)} aria-label="Закрыть">×</button>
            </div>
            <div className="tc-notes-history-body">
              {notesHistoryLoading ? (
                <div className="loading">Загрузка...</div>
              ) : notesHistoryRows.length === 0 ? (
                <div className="tc-notes-history-empty">
                  <p>Записей нет.</p>
                  <p className="tc-notes-history-hint">
                    История ведётся с момента подключения этой функции — более ранние правки
                    не фиксировались.
                  </p>
                </div>
              ) : (
                <>
                  <div className="tc-notes-history-legend">
                    <span className="nd-removed">удалено</span>
                    <span className="nd-added">добавлено</span>
                  </div>
                  <ul className="tc-notes-history-list">
                    {notesHistoryRows.map(ev => {
                      // Примечание участника лежит как { tc_id, cp_name, text },
                      // примечание тендера — обычной строкой (тот же формат, что
                      // пишет форма тендера). Достаём текст из обоих.
                      const before = noteHistoryText(ev.old_value)
                      const after = noteHistoryText(ev.new_value)
                      const parts = diffWords(before, after)
                      const author = ev.changed_by_name
                        || ROLE_LABELS_MAP[ev.changed_by_role]
                        || ev.changed_by_role
                        || 'без имени'
                      const kind = !before ? 'Примечание добавлено' : !after ? 'Примечание очищено' : 'Примечание изменено'
                      return (
                        <li key={ev.id} className="tc-notes-history-item">
                          <div className="tc-notes-history-meta">
                            <span className="tc-notes-history-when">{formatDateTime(ev.changed_at)}</span>
                            <span className="tc-notes-history-who">{author}</span>
                          </div>
                          <div className="tc-notes-history-kind">{kind}</div>
                          <div className="tc-notes-diff">
                            {parts.length === 0 ? (
                              <span className="tc-notes-diff-empty">— пусто —</span>
                            ) : (
                              parts.map((p, idx) => (
                                <span
                                  key={idx}
                                  className={p.type === 'added' ? 'nd-added' : p.type === 'removed' ? 'nd-removed' : undefined}
                                >
                                  {p.text}
                                </span>
                              ))
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setNotesHistoryFor(null)}>Закрыть</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default TendersPage

// «Расценка: N из M» под описанием тендера на материалы: сколько позиций ВОР расценено, переход в расценку. Позиции
// разбирает служба osp-api заранее (supplyImport), поэтому статус есть и у тендера, расценку которого не открывали:
// «ВОР не загрузился» (причина — в подсказке), «нет ВОР», «загружается»; «открыть» — пока служба его не смотрела.
const PRICING_STATUS = {
  issues: { text: 'ВОР не загрузился', cls: ' is-warn' },
  no_vor: { text: 'нет ВОР', cls: ' is-muted' },
  pending: { text: 'загружается', cls: ' is-muted' },
  locked: { text: 'завершён', cls: ' is-muted' },
}
function SupplyPricingLink({ tender, progress }) {
  const has = progress && progress.positions > 0
  const pct = has ? Math.round((progress.priced / progress.positions) * 100) : 0
  const st = !has ? PRICING_STATUS[progress?.status] : null
  const reasons = st && progress.status === 'issues'
    ? (progress.issues || []).map((i) => `«${i.file_name || i.name || 'ВОР'}»: ${pricingIssueText(i)}`).join('\n')
    : ''
  // Сметный отдел обновил ВОР, а снабжение изменения ещё не смотрело (версии ВОР, миграция 20261029).
  const changed = progress?.changes?.length ? supplyChangesText(progress.changes) : ''
  return (
    <Link
      to={`/tenders/materials/${tender.id}/pricing`}
      className={`link tp-pricing-link${has && progress.priced === progress.positions ? ' is-complete' : ''}${st?.cls || ''}`}
      title={[reasons ? `Позиции ВОР не загрузились:\n${reasons}` : 'Расценка материалов ВОР снабжением на сайте', changed].filter(Boolean).join('\n\n')}
    >
      <span>Расценка: <span className="ui-num">{has ? `${progress.priced} из ${progress.positions}` : (st?.text || 'открыть')}</span></span>
      {has && (
        <span className="tp-pricing-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
      )}
      {changed && <span className="tp-pricing-changed">ВОР изменён</span>}
    </Link>
  )
}

// Подсказка «ВОР изменён»: что случилось с каждым ВОР (непросмотренные версии, последние пять).
function supplyChangesText(changes) {
  const fmt = (iso) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  const lines = changes.slice(-5).reverse().map((r) => `${fmt(r.created_at)} · ВОР «${r.estimate_name}»: ${revisionTitle(r)}`)
  return `ВОР изменён — снабжение ещё не смотрело:\n${lines.join('\n')}${changes.length > 5 ? `\nи ещё ${changes.length - 5}` : ''}`
}

// Причина отказа разбора файла ВОР одной фразой (подробно — на странице расценки).
const PRICING_ISSUE_TEXT = {
  no_sheet: 'нет листа «Материалы» и листа ВОР с колонкой «КОД»',
  no_header: 'не найдена шапка листа',
  no_material_codes: 'нет строк с кодом «мат.»',
  empty: 'нет позиций',
  broken: 'файл не читается как Excel',
  too_large: 'файл слишком большой — загрузится при открытии расценки',
  timeout: 'разбор занял слишком долго — загрузится при открытии расценки',
  memory: 'файл слишком тяжёлый — загрузится при открытии расценки',
  missing: 'файла нет в хранилище — загрузите его в «ВОРы и РД» заново',
  too_many: 'больше 20 000 позиций — проверьте лист и колонки',
}
function pricingIssueText(i) {
  return PRICING_ISSUE_TEXT[i.kind] || 'не скачался, повторим'
}
