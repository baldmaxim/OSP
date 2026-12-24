import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { db } from '../api'
import { fetchAllRowsParallel } from '../utils/fetchAllRows'
import {
  loadPriceColumnMap, savePriceColumnMap, cleanNumericValue, detectStartRow, readPriceWorkbook, sheetRows, parsePriceRows,
} from '../utils/priceExcelImport'
import { normName, supplyKey, rateUnitPrice } from '../utils/supplyRateHelpers'
import { isWorkItem, aggregateEstimate } from '../utils/vorMaterials'
import { buildWorkPositions } from '../utils/workPricingModel'
import { fmtMoney, concatCombinedEstimate, getHeaderKeys } from '../utils/tenderEstimateView'
import { reorderSiblings } from '../utils/appendixTree'
import { sanitizeUserText, sanitizeDeep } from '../utils/text'
import { describeSupabaseError, isAuthError, SESSION_EXPIRED_MESSAGE } from '../utils/supabaseError'
import { STAFF_TABS, toTenderView, tabSummaries, phaseSummaryText, docSectionCounts, isWorksTender } from '../utils/tenderScreenModel'
import { useRole } from '../contexts/RoleContext'
import useBodyClass from '../hooks/useBodyClass'
import '../components/ParticipantsTable.css'
import VorDocsModal from '../components/VorDocsModal'
import { useContractTemplateFile } from '../hooks/useContractTemplateFile'
import { IconPencil, IconHistory, IconCalendar, IconComment, IconFileCheck, IconUsers } from '../components/icons/ActionIcons'
import { IconCoins, IconCompare, IconDocsStack, IconFileText, IconFolder } from '../components/icons/ToolbarIcons'
import { IconCalculator, IconDocument, IconHardHat, IconPackage } from '../components/icons/TenderHubIcons'
import { IconFileSpreadsheet } from '../components/icons/BsmIcons'
import { isMainConstructionTender, tenderNotesAccess } from '../utils/tenderNotesAccess'
import { TenderRestartHeaderMark } from '../components/TenderRestartMark'
import AccessDenied from '../components/AccessDenied'
import FilterDropdown from '../components/FilterDropdown'
import TenderScreen from '../components/tender-screen/TenderScreen'
import useTenderTabParam from '../components/tender-screen/useTenderTabParam'
import TenderHistoryDialog from '../components/tender-screen/staff/TenderHistoryDialog'
import TenderPackageSection from '../components/tender-screen/staff/TenderPackageSection'
import TenderAnalysisSection, { TenderMaterialsPane, TenderWorksPane } from '../components/tender-screen/staff/TenderAnalysisSection'
import PriceSheetConfigDialog from '../components/pricing/PriceSheetConfigDialog'
import TenderProposalsSection from '../components/tender-screen/staff/TenderProposalsSection'
import TenderParticipantsSection from '../components/tender-screen/staff/TenderParticipantsSection'
import TenderDocLinks from '../components/tender-screen/staff/TenderDocLinks'
import { countVorRdDocsByCategory, RD_CATEGORY, VOR_STATEMENT_CATEGORY, LEGACY_VOR_CATEGORY } from '../services/tenderVorRd'
import { fetchTenderDocsBrief } from '../services/tenderDocs'
import { replaceTenderEstimate, replaceSummary, loadEditorEstimateSnapshot, findCurrentEstimateNamesByDocuments } from '../services/tenderEstimate'
import { fetchDocuments, fetchFileBytes } from '../services/s3'
import {
  isExcelFileName, estimateNameFromFile, liveManagedEstimate, liveLinkCheck, LIVE_MANAGED_HINT, LIVE_UNKNOWN_HINT, BOOK_UNRESOLVED_HINT,
} from '../utils/vorImportBooks'
import { isCurrentEstimateRow } from '../utils/tenderEstimateVersions'
import { useEstimatLiveSummary, useEstimatPublicationRefresh } from '../hooks/useEstimatLive'
import { liveSlotFromHash, liveCounts, canViewLivePrices } from '../utils/estimatLiveUiModel'
// Порядок CSS важен: базовые стили таблиц (Tenders.css) → карточка (TenderDetail.css) → экран тендера (TenderScreen.css,
// перебивает прежние правила шапки и вкладок) → шрифт и рабочий слой (workUi.css — последним).
// Базовые стили таблиц (.data-table: ширина 100 %, шапка, выравнивание) — из реестра тендеров. Без этого
// импорта они были только у того, кто сначала открыл реестр: экономист приходит в тендер из «Планов
// затрат» и «Проверки КП», и таблица участников сжималась до минимальной ширины, справа — пусто
// (30.10.2026).
import '../components/Tenders.css'
import '../components/TenderDetail.css'
import '../components/tender-screen/TenderScreen.css'
import '../styles/fonts.css'
import '../styles/workUi.css'

// Значки вкладок-карточек и подвкладок экрана (ключи — STAFF_TABS): «где что» видно по значку, не только по цвету и тексту.
const TAB_ICONS = {
  pkg: <IconDocsStack size={18} />,
  anl: <IconCalculator size={18} />,
  kp: <IconCompare size={18} />,
  part: <IconUsers size={18} />,
}
const SUB_ICONS = {
  vor: <IconFileSpreadsheet size={15} />,
  rd: <IconFolder size={15} />,
  tz: <IconFileText size={15} />,
  graph: <IconCalendar size={15} />,
  bsm: <IconFileCheck size={15} />,
  pz: <IconCoins size={15} />,
  works: <IconHardHat size={15} />,
  mats: <IconPackage size={15} />,
  docs: <IconDocument size={15} />,
}

// Подписи статусов участника тендера — для истории и отчёта «Работа инженеров»
// (в выпадающем списке те же значения).
const PARTICIPANT_STATUS_LABEL = {
  request_sent: 'Запрос отправлен',
  accepted_for_work: 'Принято в работу',
  proposal_provided: 'КП предоставлено',
  declined: 'Отказ',
}

// task 406/407/408: normName и supplyKey вынесены в ../utils/supplyRateHelpers
// (переиспользуются в TenderProposalsCompare для колонки «Цена от снабжения»).

// task 405: выбор листа/столбцов при импорте расценок снабжения (поля, разбор и окно — общие с расценкой работ:
// utils/priceExcelImport.js, components/pricing/PriceSheetConfigDialog.jsx)
const SUPPLY_COLS_LS_KEY = 'supply-rates-cols'

// task 345 + 346: сопоставление столбцов Excel — как в «Анализ ВОР/КП».
// Объёмы только раздельные: workVolume + materialVolume. Общий объём не нужен.
const VOR_COLUMN_FIELDS = [
  { key: 'num',            label: '№ п/п',              default: 0 },
  { key: 'code',           label: 'КОД (мат./Р)',       default: 1 },
  { key: 'name',           label: 'Наименование',       default: 2 },
  { key: 'unit',           label: 'Ед. изм.',           default: 3 },
  { key: 'workVolume',     label: 'Объём работ',        default: 4 },
  { key: 'materialVolume', label: 'Объём материалов',   default: 5 },
  { key: 'note',           label: 'Примечание',         default: null },
]
const VOR_DEFAULT_COLUMN_MAP = Object.fromEntries(VOR_COLUMN_FIELDS.map(f => [f.key, f.default]))
const VOR_COLUMN_CHOICES_COUNT = 26
const VOR_COLUMN_MAP_STORAGE_KEY = 'tender-vor-column-map'

// Глубина иерархической нумерации: «1» → 1, «1.2» → 2, «1.2.3» → 3.
// Берём ведущий числовой токен (поддержка . - ) как разделителей).
function numberDepth(s) {
  if (s == null) return 0
  const m = String(s).trim().match(/^[№\s.]*(\d+(?:[.\-)]\d+)*)/)
  if (!m) return 0
  return m[1].split(/[.\-)]/).filter(Boolean).length
}

function TenderDetailPage() {
  const { tenderId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const activeTenderId = useRef(tenderId)
  activeTenderId.current = tenderId
  const { userProfile, canEdit, canView, scopedObjectIds, role, isEmployee, previewActive, user } = useRole()
  // Рабочий слой экрана: окна и меню, вынесенные в <body>, оформляются под ui-work (workUi.css).
  useBodyClass('ui-work-portal')
  // Вкладка и подвкладка — в адресе (?tab=…&sub=…): F5 и прямая ссылка открывают то же место.
  const { tab: activeTab, sub: activeSub, setTab, setSub } = useTenderTabParam()
  // task 333: гейт add/edit/delete для раздела «tenders»
  const canEditTenders = canEdit('tenders')

  const [tender, setTender] = useState(null)
  // Без права правки строка «Тендерный пакет» архива есть и тогда, когда в пакете только общий шаблон договора подряда.
  const contractTemplate = useContractTemplateFile(!canEditTenders && !tender?.deleted_at && isWorksTender(tender))
  const liveAllowed = !!(isEmployee && tender?.id === tenderId && tender.tender_type !== 'materials'
    && (canView('tenders') || canView('vors')) && !previewActive && (!scopedObjectIds.length || scopedObjectIds.includes(tender.object_id)))
  const canLivePrices = canViewLivePrices({ allowed: liveAllowed && canView('estimat_prices'), previewActive,
    scopeIds: scopedObjectIds, objectId: tender?.object_id })
  const canLiveEdit = canEditTenders || canEdit('vors')
  const liveAccessKey = JSON.stringify([role, user?.id || null, !!previewActive, !!liveAllowed, !!canLivePrices, !!canLiveEdit, !!canEditTenders, [...scopedObjectIds].sort()])
  const liveRead = useEstimatLiveSummary({ tenderId, allowed: liveAllowed, status: tender?.status,
    deletedAt: tender?.deleted_at, accessKey: liveAccessKey })
  const selectedSlotId = activeTab === 'pkg' && activeSub === 'vor' ? liveSlotFromHash(location.hash) : null
  const liveSummary = liveRead.data?.tenderId === tenderId && liveRead.data?.objectId === tender?.object_id ? liveRead.data : null
  // Примечания участников (utils/tenderNotesAccess.js): привязанный к объектам сотрудник их не видит. Руководитель
  // строительства в тендере основного строительства видит оба примечания — тендера и участников — только для чтения
  // (просьба пользователя 04.12.2026, как в реестре /tenders/construction).
  const notesAccess = tenderNotesAccess({
    role, scoped: scopedObjectIds.length > 0, canEditTenders, construction: isMainConstructionTender(tender),
  })
  const hideNotes = !notesAccess.visible
  const canEditNotes = notesAccess.editable
  const [tenderCounterparties, setTenderCounterparties] = useState([])
  // Когда КП контрагента фактически попало на сайт: counterparty_id → ISO-дата.
  // Источник — загруженный файл КП, а если файла нет (кабинет подрядчика) — строки расценок.
  const [kpUploadedAt, setKpUploadedAt] = useState({})
  const [loading, setLoading] = useState(true)
  // task 346: число контрагентов с загруженными КП — обновляет дочерний компонент, когда вкладку «Сводные КП» открыли;
  // до этого (null) сводка карточки берёт число участников с датой загрузки КП (kpUploadedAt).
  const [proposalsCount, setProposalsCount] = useState(null)
  // Число позиций таблицы «Материалы» («Все (N)»), как только панель его сообщила; до того — материалы вкладки «ВОР».
  const [supplyPositions, setSupplyPositions] = useState(null)
  // Карточки документов тендера (id, section, is_final): слова и счётчики ТЗ / График / БСМ, «Прочие документы тендера (N)».
  const [tenderDocsBrief, setTenderDocsBrief] = useState([])
  // false — столбца раздела в базе нет (миграция 20270314 не применена): подвкладки ТЗ / График / БСМ — подсказка, «Прочие» — все карточки.
  const [docSectionsSupported, setDocSectionsSupported] = useState(null)
  // «Прочие документы тендера» (2.3): раскрыт ли блок и открывали ли его (таблицу грузим при первом раскрытии).
  const [otherDocsOpen, setOtherDocsOpen] = useState(false)
  const [otherDocsMounted, setOtherDocsMounted] = useState(false)

  // task 259: смета тендера (импорт из Excel → проверка → сохранение)
  // Все строки — только для КП по версиям. Для вкладки ВОР, экспорта и анализа
  // расценок используем отдельную производную текущего состава.
  const [editor,setEditor] = useState(null)
  // Чтение, запись и сбой чтения сохраняют последний подтверждённый снимок того же тендера: «Работы», «Материалы» и
  // «Сравнение КП» остаются с ним смонтированными (ввод и выбор не теряются). Текущий состав — по-прежнему только editorReady.
  const setEditorStatus = status => setEditor(prev => ({ tenderId, status, snapshot: prev?.tenderId === tenderId ? prev.snapshot ?? null : null }))
  const editorReady=editor?.tenderId===tenderId && editor.status==='ready'
  const allEstimateItems=useMemo(()=>editorReady?editor.snapshot.rows:[],[editorReady,editor])
  const estimateItems = useMemo(() => allEstimateItems.filter(isCurrentEstimateRow), [allEstimateItems])
  const previewBasis=useRef(null)
  const estimateFileAttempt=useRef(0)
  const estimateWrite=useRef(false)
  const estimateRequest = useRef(0)
  const estimateFileRef = useRef(null)
  const [pendingWorkbook, setPendingWorkbook] = useState(null)
  // id вложения «Файлы ВОР», из которого разобран предпросмотр (null — файл с компьютера, «Импорт из Excel»): уходит в сохранение
  // как p_document, версия ВОР запоминает файл. Ставится вместе с previewBasis.
  const estimateDocumentId = useRef(null)
  // Книги Excel, только что загруженные в «Файлы ВОР» (или выбранные кнопкой пустой вкладки): окна импорта открываются по одному;
  // «Отмена» оставляет файл вложением и переходит к следующей. Элемент — { file | book, documentId, estimateName }: file — файл с
  // компьютера, book — вложение, байты которого ещё читать из хранилища; estimateName — название ВОР (имя файла или прежнего ВОР, если
  // это новая версия его книги). queueOpening — следующая книга читается (второе окно не открываем), queueTick перезапускает очередь.
  const [importQueue, setImportQueue] = useState([])
  const queueOpening = useRef(false)
  const [queueTick, setQueueTick] = useState(0)
  // Подсказка вместо окна импорта (состав ВОР ведёт EstiMat).
  const [vorImportHint, setVorImportHint] = useState(null)
  const [estSheetNames, setEstSheetNames] = useState([])
  const [estSelectedSheet, setEstSelectedSheet] = useState('')
  const [estStartRow, setEstStartRow] = useState('2')
  const [estEndRow, setEstEndRow] = useState('')
  // true, если «По строку» подставлено автоматически по строке «Итого».
  const [estEndAuto, setEstEndAuto] = useState(false)
  // task 348: название текущего загружаемого ВОРа (например, «Электрика», «ОВ»)
  // и название выбранного для просмотра (или 'all' для объединённого ВОРа).
  const [estDocName, setEstDocName] = useState('')
  const [selectedDocName, setSelectedDocName] = useState('all')
  const [showEstimateModal, setShowEstimateModal] = useState(false)
  const [parsedEstimate, setParsedEstimate] = useState(null) // предпросмотр до сохранения
  const [estimateSaving, setEstimateSaving] = useState(false)
  const [collapsedSections, setCollapsedSections] = useState(new Set())
  // task 345: сопоставление столбцов Excel — persist в localStorage между сессиями.
  const [estColumnMap, setEstColumnMap] = useState(() => {
    try {
      const saved = localStorage.getItem(VOR_COLUMN_MAP_STORAGE_KEY)
      if (!saved) return { ...VOR_DEFAULT_COLUMN_MAP }
      const parsed = JSON.parse(saved)
      const result = { ...VOR_DEFAULT_COLUMN_MAP }
      for (const f of VOR_COLUMN_FIELDS) {
        const v = parsed?.[f.key]
        if (v === null) result[f.key] = null
        else if (Number.isInteger(v) && v >= 0 && v < VOR_COLUMN_CHOICES_COUNT) result[f.key] = v
      }
      return result
    } catch {
      return { ...VOR_DEFAULT_COLUMN_MAP }
    }
  })

  useEffect(() => {
    try { localStorage.setItem(VOR_COLUMN_MAP_STORAGE_KEY, JSON.stringify(estColumnMap)) }
    catch { /* localStorage недоступен — игнорируем */ }
  }, [estColumnMap])

  // task 398: расценки от снабжения по материалам ВОР (отдельная вкладка)
  const [supplyRates, setSupplyRates] = useState([])
  const supplyFileRef = useRef(null)
  const [supplyImportReport, setSupplyImportReport] = useState(null)
  const [supplyConflictDecisions, setSupplyConflictDecisions] = useState({})
  const [supplyImporting, setSupplyImporting] = useState(false)
  // task 405: конфиг-модалка выбора листа/столбцов перед парсингом
  // { workbook, sheetNames, sheetName, startRow, endRow, columnMap, fileName, docName }
  const [supplyConfig, setSupplyConfig] = useState(null)
  // ВОР, в который загружаются цены из Excel (выбирается в таблице расценки — «загрузить цены из Excel»).
  const [supplySelectedDoc, setSupplySelectedDoc] = useState('all')
  // Таблица расценки перечитывает данные, когда карточка записала сама (импорт Excel).
  const [supplyRefreshToken, setSupplyRefreshToken] = useState(0)

  // Состояния для добавления участников
  const [showAddParticipantModal, setShowAddParticipantModal] = useState(false)
  const [availableCounterparties, setAvailableCounterparties] = useState([])
  const [selectedParticipants, setSelectedParticipants] = useState(new Set())
  const [loadingCounterparties, setLoadingCounterparties] = useState(false)
  const [participantSearchQuery, setParticipantSearchQuery] = useState('')
  const [participantWorkTypeFilter, setParticipantWorkTypeFilter] = useState('')

  // История изменений тендера
  const [auditLog, setAuditLog] = useState([])
  const [loadingAuditLog, setLoadingAuditLog] = useState(false)
  const [auditLogError, setAuditLogError] = useState(null)

  // Примечание тендера (inline-редактирование)
  const [notesDraft, setNotesDraft] = useState('')
  const [notesSaving, setNotesSaving] = useState(false)
  const [notesSavedAt, setNotesSavedAt] = useState(null)

  // task 396/397: документы тендера внутри карточки (S3, owner_type='tender')
  // категория 'vor' — «ВОРы и РД», 'tender_package' — «Тендерный пакет»
  // Файлы раздела «ВОРы и РД» по категориям: total — «Документы (N)» архива, rd — «РД k» на карточке и в подвкладке.
  // vor: null — число файлов ВОР ещё не прочитано (не «0 файлов»: от него зависит текст пустой вкладки «ВОР» и сводка).
  const [vorRdCounts, setVorRdCounts] = useState({ total: 0, rd: 0, vor: null })
  const vorRdCountRequest=useRef(0)
  const [packageDocsModalOpen, setPackageDocsModalOpen] = useState(false)
  // Окно «Документы (N)» строки архива «ВОРы и РД»: списки РД, ВОР и прежних файлов.
  const [vorRdDocsModalOpen, setVorRdDocsModalOpen] = useState(false)
  // Файлы ВОР и РД изменили в окне «Документы (N)»: растёт — смонтированные панели («Файлы ВОР», «РД») перечитывают список.
  const [vorRdFilesVersion, setVorRdFilesVersion] = useState(0)
  const [packageDocCount, setPackageDocCount] = useState(0)

  const refreshDocCount = async (category, setCount) => {
    try {
      const { count, error } = await db
        .from('s3_documents')
        .select('id', { count: 'exact', head: true })
        .eq('owner_type', 'tender')
        .eq('owner_id', tenderId)
        .eq('doc_category', category)
      if (error) throw error
      setCount(count || 0)
    } catch (err) {
      console.error('Ошибка загрузки счётчика документов тендера:', err.message)
    }
  }
  // «ВОРы и РД» считаем по всем категориям раздела: РД (PDF), ВОР и файлы,
  // загруженные до разделения (миграция 20260918); тем же запросом — отдельно РД.
  const refreshVorDocCount = async (invalidateOnError=false) => {
    const request=++vorRdCountRequest.current
    try {
      const counts = await countVorRdDocsByCategory(tenderId)
      if (activeTenderId.current===tenderId&&request===vorRdCountRequest.current){setVorRdCounts(counts);return true}
      return false
    } catch (err) {
      if(invalidateOnError===true){
        if(activeTenderId.current===tenderId&&request===vorRdCountRequest.current)setVorRdCounts(v=>({...v,total:null,vor:null}))
      }else console.error('Ошибка загрузки счётчика ВОРов и РД:', err.message)
      return false
    }
  }
  const refreshPackageDocCount = () => refreshDocCount('tender_package', setPackageDocCount)

  // task 410: какие «тяжёлые» части уже подгрузили — чтобы не грузить повторно
  // при переключении и не грузить всё сразу при открытии тендера.
  const loadedTabsRef = useRef(new Set())
  // История — окном: грузится при первом открытии (loadAuditLog), после действий страницы перечитывается, только если
  // окно уже открывалось. historyBtnRef — значок «История»: на него возвращается фокус при закрытии окна.
  const [historyOpen, setHistoryOpen] = useState(false)
  const historyLoadedRef = useRef(false)
  const historyBtnRef = useRef(null)

  useEffect(() => {
    if (tenderId) {
      // На открытии — только то, что нужно для карточки и вкладки «ВОР» по умолчанию.
      // История и расценки снабжения грузятся лениво при первом открытии окна и подвкладки.
      loadedTabsRef.current = new Set()
      historyLoadedRef.current = false
      setHistoryOpen(false)
      setAuditLog([])
      setAuditLogError(null)
      setProposalsCount(null)
      setEditor(null)
      previewBasis.current=null
      estimateFileAttempt.current++
      estimateDocumentId.current=null
      setImportQueue([])
      setVorImportHint(null)
      setVorRdCounts(v=>({...v,vor:null}))
      setParsedEstimate(null)
      setSupplyPositions(null)
      setOtherDocsOpen(false)
      setOtherDocsMounted(false)
      fetchTenderData()
      fetchEstimateItems()
      refreshVorDocCount()
      refreshPackageDocCount()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenderId])

  // Число карточек документов («Прочие документы тендера (N)»): одна короткая выборка на открытие и после правок документов.
  const [tenderDocsVersion, setTenderDocsVersion] = useState(0)
  const bumpTenderDocs = () => setTenderDocsVersion((v) => v + 1)
  useEffect(() => {
    if (!tenderId) return undefined
    let alive = true
    fetchTenderDocsBrief(tenderId)
      .then(({ rows, sectionsSupported }) => { if (alive) { setTenderDocsBrief(rows); setDocSectionsSupported(sectionsSupported) } })
      .catch((err) => { if (alive) { setTenderDocsBrief([]); console.error('Ошибка загрузки карточек документов тендера:', err.message) } })
    return () => { alive = false }
  }, [tenderId, tenderDocsVersion])

  // task 410: ленивые загрузки (один раз на тендер).
  //  • «Сводные КП» → fetchSupplyRates (нужны для колонок снабжения).
  // Таблица расценки снабжения: после первого открытия подвкладки «Материалы» остаётся смонтированной (скрытой), чтобы
  // возврат не грузил всё заново и не терял незаконченный ввод.
  const [supplyOpenedFor, setSupplyOpenedFor] = useState(null)
  // То же для «Работ»: цены работ грузятся при первом открытии подвкладки и после него остаются на странице.
  const [worksOpenedFor, setWorksOpenedFor] = useState(null)
  const onSupplyRates = useCallback((rows) => {
    loadedTabsRef.current.add('supply')
    setSupplyRates(rows)
  }, [])

  useEffect(() => {
    if (!tenderId) return
    const loaded = loadedTabsRef.current
    // В подвкладке «Материалы» цены грузит её таблица и отдаёт карточке (onSupplyRates) — второй загрузки тех же цен не нужно.
    if (activeTab === 'kp' && !loaded.has('supply')) {
      loaded.add('supply')
      fetchSupplyRates()
    }
    if (activeTab === 'anl' && activeSub === 'mats') setSupplyOpenedFor(tenderId)
    if (activeTab === 'anl' && activeSub === 'works') setWorksOpenedFor(tenderId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, activeSub, tenderId])


  // task 259: загрузка сохранённой сметы тендера
  // task 366: paginated fetch to avoid PostgREST 1000-row default limit
  // Страницы грузятся параллельно. Сортировка с тай-брейком по id обязательна:
  // row_number уникален только внутри одного ВОРа, и при нескольких ВОРах порядок
  // по нему одному неоднозначен — на границах страниц строки терялись/дублировались.
  // Версии ВОР: намеренно читаем все (включая прежние для сравнения КП).
  // Остальные потребители страницы получают только estimateItems (текущие).
  const fetchEstimateItems = async () => {
    if(activeTenderId.current!==tenderId)return false
    const request = ++estimateRequest.current
    setEditorStatus('loading')
    try {
      const snapshot = await loadEditorEstimateSnapshot(tenderId)
      if (request === estimateRequest.current && activeTenderId.current===tenderId) { setEditor({tenderId,status:'ready',snapshot}); return true }
      return false
    } catch {
      if (request === estimateRequest.current && activeTenderId.current===tenderId) setEditorStatus('error')
      return false
    }
  }

  // task 398: загрузка расценок снабжения тендера. Если миграция ещё не
  // применена — таблицы нет, тихо работаем без расценок (колонка покажет «—»).
  const fetchSupplyRates = async () => {
    try {
      // Постранично: PostgREST отдаёт максимум 1000 строк за запрос, а расценок у больших
      // ВОР (тысячи позиций) заметно больше — без пагинации загружалась только 1000,
      // из-за чего часть материалов оставалась без цены снабжения.
      // Тай-брейк по id — стабильный порядок между страницами.
      const rows = await fetchAllRowsParallel((from, to, withCount) => db
        .from('tender_vor_supply_rates')
        .select('*', withCount ? { count: 'exact' } : undefined)
        .eq('tender_id', tenderId)
        .order('id', { ascending: true })
        .range(from, to))
      setSupplyRates(rows)
      return rows
    } catch (err) {
      console.error('Ошибка загрузки расценок снабжения:', err.message)
      setSupplyRates([])
      return []
    }
  }

  // Авто-граница таблицы ВОР: последняя строка, где в любом столбце значение начинается
  // со слова «Итого», считается итоговой. Таблица заканчивается ПЕРЕД ней (строку «Итого»
  // исключаем). Возвращает значение для поля «По строку» (совпадает с 0-based индексом
  // строки «Итого» — при парсинге это же число исключает её из диапазона) или '' если не найдено.
  const detectEstimateEndRow = (sheet) => {
    if (!sheet) return ''
    try {
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 })
      let lastItogo = -1
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        if (!row) continue
        if (row.some((cell) => /^итог/i.test(String(cell ?? '').trim()))) lastItogo = i
      }
      return lastItogo > 0 ? String(lastItogo) : ''
    } catch {
      return ''
    }
  }

  // Открыть окно импорта книги Excel: чтение файла → выбор листа, строк и столбцов → предпросмотр → «Сохранить ВОР в тендер».
  // file — файл с компьютера или вложение «Файлы ВОР», прочитанное из хранилища (File); documentId — id этого вложения: в сохранение
  // уходит как p_document. estimateName — название ВОР в окне: у новой версии книги это название ВОР, в который вошла прежняя версия
  // (тогда сохранение идёт с его p_expected_version новой версией того же состава), иначе имя файла. Одно окно за раз: следующий
  // вызов заменяет прежнее состояние импорта (очередь книг ждёт свободного окна).
  const openEstimateImport = async (file, { documentId = null, estimateName = null } = {}) => {
    if (!file || !editorReady) return
    const basis=editor.snapshot, attempt=++estimateFileAttempt.current
    previewBasis.current=null
    estimateDocumentId.current=null
    setParsedEstimate(null);setPendingWorkbook(null)
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      if (activeTenderId.current!==tenderId||attempt!==estimateFileAttempt.current) return
      const workbook = XLSX.read(data, { type: 'array' })
      const names = workbook.SheetNames || []
      previewBasis.current=basis
      estimateDocumentId.current=documentId
      setPendingWorkbook(workbook)
      setEstSheetNames(names)
      setEstSelectedSheet(names[0] || '')
      setEstStartRow('2')
      // task: авто-определение конца таблицы по строке «Итого» (можно поправить вручную).
      const autoEnd = detectEstimateEndRow(workbook.Sheets[names[0]])
      setEstEndRow(autoEnd)
      setEstEndAuto(!!autoEnd)
      // task 348: дефолт названия документа — имя файла без расширения.
      // Пользователь может переименовать перед сохранением.
      const baseName = estimateName || file.name.replace(/\.[^.]+$/, '').trim() || 'ВОР'
      setEstDocName(baseName)
      setShowEstimateModal(true)
    } catch (error) {
      if(attempt===estimateFileAttempt.current&&activeTenderId.current===tenderId)alert('Ошибка чтения файла: ' + error.message)
    }
    if (attempt===estimateFileAttempt.current&&estimateFileRef.current) estimateFileRef.current.value = ''
  }

  // «Импорт из Excel» / «+ Добавить ВОР»: файл с компьютера, без привязки к вложению.
  const handleEstimateFileSelect = async (e) => {
    const file = e.target.files[0]
    if (!file || !editorReady) return
    await openEstimateImport(file)
  }

  // К какому ВОР относится книга. Новая версия файла, из которого загружена текущая версия какого-либо ВОР, — тот же ВОР (его
  // название): иначе сохранение не нашло бы p_expected_version и завело второй состав. Остальные книги — имя файла. Не удалось
  // прочитать — null (окно не открываем: второй ВОР молча заводить нельзя). Несколько разных ВОР — неоднозначно, берём имя файла.
  const resolveBookEstimateName = async (doc, { uploaded }) => {
    const fallback = estimateNameFromFile(doc.file_name)
    if (uploaded && !doc.version_group_id) return fallback
    try {
      const siblings = doc.version_group_id
        ? (await fetchDocuments('tender', tenderId, VOR_STATEMENT_CATEGORY)).filter((d) => d.version_group_id === doc.version_group_id) : []
      const names = await findCurrentEstimateNamesByDocuments(tenderId, [doc.id, ...siblings.map((d) => d.id)])
      return names.length === 1 ? names[0] : fallback
    } catch {
      return null
    }
  }

  // Поставить книги в очередь импорта (без повторов по вложению); не удалось определить ВОР — подсказка.
  const enqueueBooks = (items, unresolved) => {
    if (activeTenderId.current!==tenderId) return
    if (unresolved) setVorImportHint(BOOK_UNRESOLVED_HINT)
    if (items.length) setImportQueue((queue) => [...queue, ...items.filter((it) => !queue.some((q) => q.documentId === it.documentId))])
  }

  // После загрузки в «Файлы ВОР» (docs — созданные вложения, files — те же файлы): книги Excel — в очередь импорта, одна за другой.
  // Только при праве правки «Тендеров» и подтверждённом составе. PDF и прочее — вложением. Окно открывается, когда проверена связь с
  // EstiMat: состав этого ВОР ведёт EstiMat — окна нет, вместо него подсказка (см. очередь ниже). Страница «ВОР», окно «ВОРы и РД»
  // и снабжение сюда не подключены: отклик ставит только вкладка «ВОР».
  const handleVorFilesUploaded = async (docs, files) => {
    if (!canEditTenders || !editorReady) return
    const books = (docs || []).map((doc, i) => ({ doc, file: files?.[i] })).filter(({ doc, file }) => doc?.id && file && isExcelFileName(file.name))
    if (!books.length) return
    setVorImportHint(null)
    const items = []
    let unresolved = false
    for (const { doc, file } of books) {
      const estimateName = await resolveBookEstimateName(doc, { uploaded: true })
      if (estimateName == null) unresolved = true
      else items.push({ file, documentId: doc.id, estimateName })
    }
    enqueueBooks(items, unresolved)
  }

  // Пустая вкладка «ВОР», файл есть, позиций нет: «Загрузить позиции из «<книга>»» — книга в очередь импорта; байты вложения читаются
  // из хранилища, когда очередь дойдёт до неё (после проверки связи с EstiMat).
  const handleLoadVorPositions = async (doc) => {
    if (!canEditTenders || !editorReady || !doc?.id) return
    setVorImportHint(null)
    const estimateName = await resolveBookEstimateName(doc, { uploaded: false })
    enqueueBooks(estimateName == null ? [] : [{ book: doc, documentId: doc.id, estimateName }], estimateName == null)
  }

  // Открыть книгу из очереди: вложение сначала читаем из хранилища.
  const openQueuedBook = async (item) => {
    let file = item.file
    if (!file) {
      try {
        file = new File([await fetchFileBytes(item.book.s3_key)], item.book.file_name)
      } catch (error) {
        alert(`Не удалось прочитать файл «${item.book.file_name}»: ${error.message || error}`)
        return
      }
      if (activeTenderId.current!==tenderId) return
    }
    await openEstimateImport(file, { documentId: item.documentId, estimateName: item.estimateName })
  }

  // Связи EstiMat: пока сводка не прочитана, книга ждёт в очереди; не удалось прочитать — окно не открываем (подсказка), чтобы не
  // затереть состав, который ведёт EstiMat.
  const liveCheck = liveLinkCheck({ allowed: liveAllowed, summary: liveSummary, hasData: !!liveRead.data, error: liveRead.error })

  // Очередь книг: следующая открывается, когда окно импорта свободно (нет окна, предпросмотра, записи), состав подтверждён и связи
  // EstiMat проверены.
  useEffect(() => {
    if (queueOpening.current || !importQueue.length) return
    if (!editorReady || showEstimateModal || parsedEstimate || pendingWorkbook || estimateSaving) return
    if (liveCheck === 'loading') return
    const [next, ...rest] = importQueue
    setImportQueue(rest)
    if (liveCheck === 'unknown') { setVorImportHint(LIVE_UNKNOWN_HINT); return }
    if (liveManagedEstimate(liveSummary?.slots, next.estimateName)) { setVorImportHint(LIVE_MANAGED_HINT); return }
    queueOpening.current = true
    openQueuedBook(next).finally(() => { queueOpening.current = false; setQueueTick((n) => n + 1) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importQueue, queueTick, editorReady, showEstimateModal, parsedEstimate, pendingWorkbook, estimateSaving, liveCheck, liveSummary])

  // Подсказка про EstiMat относится к вкладке «ВОР»: ушли с неё — снимаем.
  useEffect(() => { setVorImportHint(null) }, [activeTab, activeSub])

  // Распознаём строки в предпросмотр (БД ещё не трогаем — пользователь проверяет)
  const handleParseEstimate = () => {
    if (!pendingWorkbook) return
    try {
      const sheet = pendingWorkbook.Sheets[estSelectedSheet || pendingWorkbook.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 })
      // task 262: уровни группировки (структуры) Excel — ws['!rows'][i].level
      const rowMeta = sheet['!rows'] || []
      const levelAt = (i) => {
        const m = rowMeta[i]
        return (m && Number.isFinite(m.level)) ? m.level : 0
      }
      const start = Math.max(0, (parseInt(estStartRow) || 2) - 1)
      const end = estEndRow ? Math.min(rows.length, parseInt(estEndRow) || rows.length) : rows.length

      // task 345: используем пользовательский маппинг столбцов
      const c = estColumnMap
      const cell = (row, idx) => (idx != null && row[idx] != null) ? String(row[idx]).trim() : ''

      const items = []
      let rowNum = 1
      let runSecLvl = 0 // текущий уровень последнего встреченного раздела (для нумерации)
      // Определяет, выглядит ли строка как «голый номер» (1, 1.1, 2-3 и т.п.).
      // Если в столбце А только цифры/точки/тире — это номер позиции, не текст раздела.
      const looksLikeBareNumber = (s) => !s ? true : /^[\d.\-)\s]+$/.test(String(s))
      for (let i = start; i < end; i++) {
        const row = rows[i]
        if (!row || row.length === 0) continue
        // № п/п: пользователь может задать свой столбец (по умолчанию A=0).
        const numA = cell(row, c.num != null ? c.num : 0)
        const code = cell(row, c.code)
        let name = cell(row, c.name)
        const unit = cell(row, c.unit)
        const note = c.note != null ? cell(row, c.note) : ''

        const workVolume = c.workVolume != null ? cleanNumericValue(row[c.workVolume]) : null
        const materialConsumption = c.materialVolume != null ? cleanNumericValue(row[c.materialVolume]) : null

        // task 346: разделы/подразделы Excel часто пишутся текстом в столбце А
        // (с объединёнными ячейками: «Часть 10. Субподрядные работы», «Раздел 10.03Б…»,
        // «Подраздел 10.03Б.02…», «Заголовок…», «Подзаголовок…», «10.03Б.02.01.07.01.01.
        // Подготовительные работы»). Наименование (C) у них пустое — раньше такие
        // строки SKIPались. Теперь если в А есть нетривиальный текст и нет других
        // данных строки → это секция, переносим текст из А в name.
        const isSectionByA = !name && !code && !unit
          && workVolume == null && materialConsumption == null
          && numA && !looksLikeBareNumber(numA)
        if (isSectionByA) name = numA
        if (!name) {
          // task 428: строка без наименования (обычно пустая строка в блоке
          // материалов). Раньше отбрасывалась через continue — данные терялись.
          // Теперь сохраняем как есть (cost_name NOT NULL → ''), чтобы позиция не
          // пропала, и подсвечиваем на рендере (см. EstimateTable, estimate-empty-row).
          items.push({
            row_number: rowNum++,
            code: code || null,
            cost_name: '',
            unit: unit || null,
            calculation_note: note || null,
            work_volume: workVolume,
            material_consumption: materialConsumption,
            is_section: false,
            outline_level: runSecLvl + 1,
            cost_type: String(runSecLvl + 1),
            original_row_number: numA || String(i + 1),
          })
          continue
        }

        // Секция: либо детектирована по А, либо строка только с наименованием.
        const isSection = isSectionByA
          || (!code && !unit && workVolume == null && materialConsumption == null)

        // task 265 + 346: уровень = группировка Excel (приоритет), иначе по иерархической
        // нумерации столбца A (1 / 1.1 / 1.1.1), иначе эвристика раздел/позиция.
        // Для секций из А берём depth по ведущему числовому коду названия.
        const exLvl = levelAt(i)
        let lvl
        if (exLvl > 0) {
          lvl = exLvl
        } else if (isSection) {
          // Для секций детектированных по А — берём depth из самого названия
          // (там обычно «10.03Б.02.01.07.01.01. Подготовительные работы»).
          const source = isSectionByA ? name : numA
          const d = numberDepth(source)
          lvl = d > 0 ? d - 1 : runSecLvl
          runSecLvl = lvl
        } else {
          lvl = runSecLvl + 1
        }

        items.push({
          row_number: rowNum++,
          code: code || null,
          cost_name: name,
          unit: unit || null,
          calculation_note: note || null,
          work_volume: workVolume,
          material_consumption: materialConsumption,
          is_section: isSection,
          outline_level: lvl,
          // Дублируем уровень в cost_type — чтобы группировка сохранялась
          // даже без миграции outline_level (cost_type есть в базовой схеме).
          cost_type: String(lvl),
          original_row_number: numA || String(i + 1),
        })
      }
      if (items.length === 0) {
        alert('Не найдено позиций сметы. Проверьте лист и диапазон строк.')
        return
      }
      setParsedEstimate(items)
      setShowEstimateModal(false)
    } catch (error) {
      alert('Ошибка распознавания: ' + error.message)
    }
  }

  // Сохранение проверенной сметы в тендер.
  // task 348: каждый ВОР сохраняется со своим estimate_name → несколько документов сосуществуют; заменяется только ВОР с этим
  // именем. Версии ВОР (миграция 20270317): замена — одной функцией базы; на прежний состав есть КП — он остаётся прежней
  // версией вместе с КП. Версия, которую видел пользователь, — из согласованного снимка редактора: ВОР успели изменить — отказ, страницу
  // перечитываем.
  const handleSaveEstimate = async () => {
    if (!editorReady || !previewBasis.current || !parsedEstimate || parsedEstimate.length === 0 || estimateWrite.current) return
    const basis=previewBasis.current
    estimateWrite.current=true
    const docName = (estDocName || '').trim() || 'Основная смета'
    setEstimateSaving(true)
    estimateRequest.current++;setEditorStatus('writing')
    try {
      const result = await replaceTenderEstimate({
        tenderId,
        estimateName: docName,
        rows: parsedEstimate,
        expectedVersion: basis.docs.find(d=>d.name===docName)?.versionId ?? null,
        versioned:basis.versioned,
        documentId: estimateDocumentId.current,
      })
      if(activeTenderId.current!==tenderId)return
      setParsedEstimate(null)
      setPendingWorkbook(null)
      previewBasis.current=null
      const reloaded=await fetchEstimateItems()
      setSelectedDocName(docName) // показать только что сохранённый документ
      alert((replaceSummary(docName, result) || `ВОР «${docName}» сохранён`)+(reloaded?'':'\nЗапись выполнена, но текущий состав не удалось перечитать. Повторите чтение.'))
    } catch (error) {
      console.error('Ошибка сохранения ВОР:', error.message)
      alert('Ошибка сохранения ВОР: ' + error.message)
      if (activeTenderId.current===tenderId) {
        if(error.kind==='error')setEditorStatus('error')
        else await fetchEstimateItems()
      }
    } finally {
      estimateWrite.current=false
      setEstimateSaving(false)
    }
  }

  // task 348: удаляем либо выбранный документ, либо все ВОРы тендера — той же функцией замены с пустым составом: на ВОР
  // с КП прежняя версия и КП остаются.
  const handleClearEstimate = async () => {
    if (!editorReady || estimateWrite.current) return
    const basis=editor.snapshot
    const isAll = selectedDocName === 'all'
    const msg = isAll
      ? 'Удалить ВСЕ ВОРы тендера? Это действие нельзя отменить. Версии, на которые есть КП, сохранятся вместе с КП.'
      : `Удалить ВОР «${selectedDocName}»? Остальные документы останутся. Если на него есть КП, он сохранится прежней версией вместе с КП.`
    if (!window.confirm(msg)) return
    const docs = basis.docs.filter(d=>isAll || d.name===selectedDocName)
    estimateWrite.current=true
    setEstimateSaving(true)
    estimateRequest.current++;setEditorStatus('writing')
    const done = []
    try {
      for (const doc of docs) {
        done.push(replaceSummary(doc.name, await replaceTenderEstimate({
          tenderId, estimateName: doc.name, rows: [], expectedVersion: doc.versionId, versioned:basis.versioned,
        })))
      }
      if(activeTenderId.current!==tenderId)return
      setSelectedDocName('all')
      // Итог показываем, только если прежняя версия осталась (на неё есть КП) — обычное удаление видно по таблице.
      const kept = done.filter((line) => /сохранена/.test(line))
      if (kept.length) alert(kept.join('\n'))
    } catch (error) {
      alert('Ошибка удаления ВОР: ' + error.message + (done.length ? `\n\nУже выполнено:\n${done.join('\n')}` : ''))
    } finally {
      if (!await fetchEstimateItems() && done.length) alert('Удаление выполнено, но состав не удалось перечитать. Повторите чтение.')
      estimateWrite.current=false
      setEstimateSaving(false)
    }
  }

  // task 398 + 405: загрузка расценок снабжения из Excel к выбранному ВОР-документу.
  // Шаг 1 — прочитать workbook и открыть конфиг-модалку (выбор листа/диапазона/столбцов).
  // Парсинг и сопоставление выполняет buildSupplyImportReport по выбору пользователя.
  const handleSupplyRatesFileSelect = async (e) => {
    const file = e.target.files[0]
    if (!file) return
    if (supplySelectedDoc === 'all') {
      alert('Выберите ВОР в таблице расценки («загрузить цены из Excel» у нужного ВОР).')
      if (supplyFileRef.current) supplyFileRef.current.value = ''
      return
    }
    const docName = supplySelectedDoc
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const workbook = readPriceWorkbook(data)
      const sheetNames = workbook.SheetNames
      const sheetName = sheetNames[0]
      // Авто-определение строки-заголовка для дефолтного значения «Со строки».
      const rows = sheetRows(workbook, sheetName)
      setSupplyConfig({
        workbook,
        sheetNames,
        sheetName,
        startRow: detectStartRow(rows),
        endRow: '',
        columnMap: loadPriceColumnMap(SUPPLY_COLS_LS_KEY),
        fileName: file.name,
        docName,
      })
    } catch (err) {
      alert('Ошибка чтения файла: ' + err.message)
    } finally {
      if (supplyFileRef.current) supplyFileRef.current.value = ''
    }
  }

  // task 405: парсинг по выбранному листу/диапазону/столбцам → отчёт (новые/без изменений/конфликты).
  const buildSupplyImportReport = () => {
    if (!supplyConfig) return
    const { workbook, sheetName, startRow, endRow, columnMap, fileName, docName } = supplyConfig
    if (columnMap.name == null || columnMap.price == null) {
      alert('Укажите столбцы «Наименование» и «Цена».')
      return
    }
    try {
      const rows = sheetRows(workbook, sheetName)
      const existingMap = new Map()
      for (const r of supplyRates) {
        if ((r.estimate_name || 'Основная смета') === docName) {
          existingMap.set(normName(r.material_name), r) // task 406: тот же ключ, что при сопоставлении
        }
      }
      const newItems = [], sameItems = [], conflictItems = []
      // Разбор строк — общий с расценкой работ (utils/priceExcelImport.js): ключ — normName наименования (task 406), повтор в файле — первое вхождение.
      for (const it of parsePriceRows(rows, { startRow, endRow, columnMap }).items) {
        const price = it.price
        const rate = { material_name: it.name, unit: it.unit, supply_price: price }
        const existing = existingMap.get(it.key)
        if (!existing) {
          newItems.push(rate)
        } else {
          const existingPrice = Number(existing.supply_price) || 0
          if (Math.abs(existingPrice - price) < 0.01) {
            sameItems.push({ ...rate, existingId: existing.id })
          } else {
            conflictItems.push({
              ...rate,
              existingId: existing.id,
              existingPrice,
              newPrice: price,
              difference: price - existingPrice,
              percentDiff: existingPrice > 0 ? ((price - existingPrice) / existingPrice * 100) : 0,
            })
          }
        }
      }
      if (newItems.length + sameItems.length + conflictItems.length === 0) {
        alert('Не найдено расценок для импорта. Проверьте выбранный лист, диапазон строк и столбцы.')
        return
      }
      savePriceColumnMap(SUPPLY_COLS_LS_KEY, columnMap)
      const decisions = {}
      conflictItems.forEach((_, idx) => { decisions[idx] = 'keep' })
      setSupplyImportReport({
        fileName,
        docName,
        totalParsed: newItems.length + sameItems.length + conflictItems.length,
        newItems, sameItems, conflictItems,
      })
      setSupplyConflictDecisions(decisions)
      setSupplyConfig(null)
    } catch (err) {
      alert('Ошибка распознавания: ' + err.message)
    }
  }

  // Загрузка цен из Excel в ВОР таблицы расценки: запомнить ВОР и открыть выбор файла.
  const startSupplyExcelImport = (estimateName) => {
    setSupplySelectedDoc(estimateName)
    supplyFileRef.current?.click()
  }

  const handleConfirmSupplyImport = async () => {
    if (!supplyImportReport) return
    setSupplyImporting(true)
    const { docName, newItems, conflictItems, sameItems } = supplyImportReport
    let added = 0, updated = 0, skipped = 0, raced = 0
    const errors = []
    try {
      if (newItems.length) {
        const payload = newItems.map(it => ({
          tender_id: tenderId,
          estimate_name: docName,
          material_name: it.material_name,
          unit: it.unit || null,
          supply_price: it.supply_price,
        }))
        // Пока готовили отчёт, позицию могли расценить на странице расценки снабжением: такие строки
        // пропускаются (а не роняют всю вставку) и попадают в отчёт.
        const { data: inserted, error } = await db.from('tender_vor_supply_rates')
          .upsert(payload, { onConflict: 'tender_id,estimate_name,material_name', ignoreDuplicates: true })
          .select('id')
        if (error) errors.push(error.message)
        else {
          added = inserted?.length || 0
          raced = payload.length - added
        }
      }
      for (let idx = 0; idx < conflictItems.length; idx++) {
        const it = conflictItems[idx]
        if (supplyConflictDecisions[idx] === 'update') {
          const { error } = await db
            .from('tender_vor_supply_rates')
            .update({ unit: it.unit || null, supply_price: it.supply_price })
            .eq('id', it.existingId)
          if (error) errors.push(error.message)
          else updated++
        } else {
          skipped++
        }
      }
      await fetchSupplyRates()
      setSupplyRefreshToken((t) => t + 1)
      let msg = `Импорт расценок снабжения «${docName}» завершён.\n`
        + `Добавлено: ${added}\nОбновлено: ${updated}\n`
        + `Без изменений: ${skipped + sameItems.length}`
      if (raced) msg += `\nУже расценены другим пользователем (пропущены — проверьте): ${raced}`
      if (errors.length) msg += `\n\nОшибок: ${errors.length}\n${errors[0]}`
      alert(msg)
      setSupplyImportReport(null)
      setSupplyConflictDecisions({})
    } catch (err) {
      alert('Ошибка импорта расценок: ' + err.message)
    } finally {
      setSupplyImporting(false)
    }
  }

  const cancelSupplyImport = () => {
    setSupplyImportReport(null)
    setSupplyConflictDecisions({})
  }
  const setSupplyDecision = (idx, d) =>
    setSupplyConflictDecisions(prev => ({ ...prev, [idx]: d }))
  const supplyDecideAll = (d) => {
    const obj = {}
    supplyImportReport.conflictItems.forEach((_, idx) => { obj[idx] = d })
    setSupplyConflictDecisions(obj)
  }

  // task 345: превью первой непустой ячейки каждого столбца — подсказка
  // «A — № п/п», «C — Наименование» в выпадающих списках сопоставления.
  const estColumnPreviews = useMemo(() => {
    const empty = Array(VOR_COLUMN_CHOICES_COUNT).fill('')
    if (!pendingWorkbook || !estSelectedSheet) return empty
    const sheet = pendingWorkbook.Sheets[estSelectedSheet]
    if (!sheet) return empty
    const result = []
    for (let col = 0; col < VOR_COLUMN_CHOICES_COUNT; col++) {
      let preview = ''
      for (let r = 0; r < 6; r++) {
        const ref = XLSX.utils.encode_cell({ r, c: col })
        const cell = sheet[ref]
        if (cell && cell.v !== undefined && cell.v !== '') {
          preview = String(cell.v).replace(/\s+/g, ' ').trim()
          if (preview) break
        }
      }
      if (preview.length > 28) preview = preview.slice(0, 28) + '…'
      result.push(preview)
    }
    return result
  }, [pendingWorkbook, estSelectedSheet])

  const updateEstColumnMap = (fieldKey, value) => {
    setEstColumnMap(prev => ({
      ...prev,
      [fieldKey]: value === '' ? null : Number(value),
    }))
  }

  const resetEstColumnMap = () => setEstColumnMap({ ...VOR_DEFAULT_COLUMN_MAP })

  // task 260: текущий набор позиций (предпросмотр имеет приоритет над сохранённым)
  // task 348: фильтрация по выбранному документу. 'all' = объединённый ВОР,
  // конкретное имя = только items этого документа.
  const docNames = useMemo(() => {
    const set = new Set(estimateItems.map(it => it.estimate_name || 'Основная смета'))
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'))
  }, [estimateItems])
  // Последний подтверждённый состав для панелей, которые не должны размонтироваться (см. setEditorStatus). Пока состав
  // подтверждён — те же массивы, что и у остальных потребителей.
  const keptSnapshot = editor?.tenderId === tenderId ? editor.snapshot ?? null : null
  const keptAllItems = useMemo(() => editorReady ? allEstimateItems : keptSnapshot?.rows ?? [], [editorReady, allEstimateItems, keptSnapshot])
  const keptItems = useMemo(() => editorReady ? estimateItems : keptAllItems.filter(isCurrentEstimateRow), [editorReady, estimateItems, keptAllItems])
  const keptDocNames = useMemo(() => editorReady ? docNames
    : [...new Set(keptItems.map(it => it.estimate_name || 'Основная смета'))].sort((a, b) => a.localeCompare(b, 'ru')), [editorReady, docNames, keptItems])
  // Чтение не удалось: панели остаются с прежним составом, но недоступны до повторного чтения.
  const panelsBlocked = !!keptSnapshot && !editorReady && editor.status === 'error'

  const editorDocNames=useMemo(()=>editorReady?editor.snapshot.docs.map(d=>d.name).sort((a,b)=>a.localeCompare(b,'ru')):[],[editor,editorReady])
  const liveLoadedVersions=useMemo(()=>new Map(editorReady?editor.snapshot.docs.filter(d=>d.seq!=null).map(d=>[d.name,d.seq]):[]),[editor,editorReady])

  useEffect(() => {
    const slot = liveSummary?.slots?.find(s => s.slotId === selectedSlotId)
    if (slot?.estimateName && editorDocNames.includes(slot.estimateName)) setSelectedDocName(slot.estimateName)
  }, [selectedSlotId, liveSummary, editorDocNames])

  const selectLiveSlot = (slotId, docName) => {
    if (docName) setSelectedDocName(docName)
    const search = new URLSearchParams(location.search)
    search.set('tab', 'package'); search.set('sub', 'vor')
    navigate({ pathname: location.pathname, search: '?' + search.toString(), hash: '#vor-' + slotId }, { replace: true })
  }
  const selectManualVor = name => {
    const linkedSlot = name !== 'all' && liveSummary?.slots?.find(s => s.estimateName === name && s.links?.some(l=>l.state!=='ended'))
    if (linkedSlot) { selectLiveSlot(linkedSlot.slotId, name); return }
    setSelectedDocName(name)
    if (liveSlotFromHash(location.hash)) navigate({ pathname: location.pathname, search: location.search, hash: '' }, { replace: true })
  }
  // Выпуск/публикация и загрузка состава — разные операции. Обновляем
  // только существующие потребители страницы, не трогаем старые КП.
  const rereadPublishedVor = async () => {
    if(activeTenderId.current!==tenderId)return
    // Обычная версия файла могла появиться даже при потерянном HTTP-ответе.
    // Переоткрытый/смонтированный список перечитываем независимо от счётчика.
    setVorRdCounts(v=>({...v,total:null,vor:null}))
    setVorRdFilesVersion(v=>v+1)
    if(!await refreshVorDocCount(true))throw new Error('Не удалось перечитать счётчик файлов ВОР')
  }
  const refreshPublishedVor=useEstimatPublicationRefresh({summary:liveSummary,loading:liveRead.loading,error:liveRead.error,
    allowed:liveAllowed,accessKey:JSON.stringify([tenderId,tender?.object_id,liveAccessKey]),onRefresh:rereadPublishedVor})
  const refreshLoadedVor = async name => {
    if (activeTenderId.current!==tenderId) return
    const ok = await fetchEstimateItems()
    if (activeTenderId.current !== tenderId) return
    await loadKpUploadedAt(tenderCounterparties)
    if (activeTenderId.current !== tenderId) return
    setProposalsCount(null)
    setSupplyRefreshToken(v => v + 1)
    setSelectedDocName(name)
    if (!ok) throw new Error('Выпуск загружен, но состав не удалось перечитать. Повторите чтение.')
  }

  // Материалов во вкладке «ВОР» (по наименованию и ед. изм., как собирает таблица расценки) — счётчик подвкладки «Материалы»,
  // пока сама таблица не открыта и не сообщила своё число.
  const vorMaterialsCount = useMemo(() => aggregateEstimate(estimateItems, 'materials').length, [estimateItems])
  // Собранных работ ВОР (по наименованию и ед. изм., ключ расценки работ) — счётчик подвкладки «Работы», пока таблица не открыта.
  const vorWorksCount = useMemo(() => buildWorkPositions(estimateItems).count, [estimateItems])

  const currentEstimate = useMemo(() => {
    if (parsedEstimate) return parsedEstimate
    if (selectedDocName === 'all') return concatCombinedEstimate(estimateItems)
    return estimateItems.filter(it => (it.estimate_name || 'Основная смета') === selectedDocName)
  }, [parsedEstimate, estimateItems, selectedDocName])

  // task 398: карта расценок (документ ∣ материал → цена).
  const supplyRatesMap = useMemo(() => {
    const m = new Map()
    for (const r of supplyRates) {
      // Точная цена, если снабжение вводило сумму, — суммы совпадут до копейки (миграция 20261020).
      m.set(supplyKey(r.estimate_name, r.material_name), rateUnitPrice(r) || 0)
    }
    return m
  }, [supplyRates])

  // Если активный документ удалён или ещё не выбран — переключаемся на 'all'.
  useEffect(() => {
    if (!editorReady || selectedDocName === 'all') return
    if (!editorDocNames.includes(selectedDocName)) setSelectedDocName('all')
  }, [editorReady, editorDocNames, selectedDocName])

  // task 262: ключи всех свёртываемых заголовков (учитывает группировку Excel)
  const estimateSectionKeys = useMemo(() => getHeaderKeys(currentEstimate), [currentEstimate])

  // Стабильная ссылка: EstimateTable обёрнута в memo, а новая функция на каждый
  // рендер страницы заставляла перестраивать всю таблицу ВОР при любом вводе.
  const toggleSection = useCallback((key) => {
    setCollapsedSections(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])
  const collapseAllSections = () => setCollapsedSections(new Set(estimateSectionKeys))
  const expandAllSections = () => setCollapsedSections(new Set())

  // task 352: экспорт ВОР в Excel — 3 листа (Исходный / Материалы / Работы). Экран тендера (08.12.2026): значок xlsx у каждого ВОР
  // дерева выгружает позиции этого документа ('all' — «Объединённый»), а не выбранного в таблице. Лист «Работы» — объёмы без цен
  // работ (решение владельца).
  const handleExportEstimate = async (docName = 'all') => {
    if (!editorReady) return
    const exportItems = docName === 'all'
      ? concatCombinedEstimate(estimateItems)
      : estimateItems.filter(it => (it.estimate_name || 'Основная смета') === docName)
    if (!exportItems || exportItems.length === 0) {
      alert('Нечего экспортировать.')
      return
    }
    // Расценки снабжения грузятся лениво (только при открытии их вкладки). Если
    // экспорт нажали с вкладки «ВОР», не посетив «Расценки снабжения», подгружаем их
    // здесь и строим локальную карту — иначе столбец «Стоимость от снабжения» пуст.
    let ratesMap = supplyRatesMap
    if (!loadedTabsRef.current.has('supply')) {
      const rows = await fetchSupplyRates()
      loadedTabsRef.current.add('supply')
      ratesMap = new Map()
      for (const r of rows || []) {
        ratesMap.set(supplyKey(r.estimate_name, r.material_name), rateUnitPrice(r) || 0)
      }
    }
    const wb = XLSX.utils.book_new()

    // ===== Лист 1: Исходный ВОР =====
    // task: столбцы «Цена материалов/работ» — контрагент заполняет их; скрытый
    // столбец «ID (не изменять)» = estimate_item_id → надёжный реимпорт без
    // угадывания столбцов и без сдвига строк (матчинг по якорю в парсере).
    const sourceHeaders = ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объём работ', 'Объём материалов', 'Стоимость материалов от снабжения', 'Цена материалов, ₽', 'Цена работ, ₽', 'ID (не изменять)']
    const sourceRows = [sourceHeaders]
    let workCount = 0
    let matCount = 0
    let exportDoc = null // текущий ВОР-документ (для сопоставления расценок снабжения)
    for (const it of exportItems) {
      if (it._isDocDivider) {
        sourceRows.push([`=== ВОР: ${it._docName} (${it._docCount} позиций) ===`, '', '', '', '', '', '', '', '', ''])
        workCount = 0
        matCount = 0
        exportDoc = it._docName
        continue
      }
      if (it.is_section) {
        sourceRows.push(['', '', it.cost_name || '', '', '', '', '', '', '', ''])
        continue
      }
      let num
      let supplyVal = ''
      if (isWorkItem(it)) {
        workCount++
        matCount = 0
        num = String(workCount)
      } else {
        matCount++
        num = workCount > 0 ? `${workCount}.${matCount}` : String(matCount)
        const price = ratesMap.get(supplyKey(it.estimate_name || exportDoc, it.cost_name))
        if (price != null) supplyVal = Math.round((Number(it.material_consumption) || 0) * Number(price) * 100) / 100
      }
      sourceRows.push([
        num,
        it.code || '',
        it.cost_name || '',
        it.unit || '',
        it.work_volume ?? '',
        it.material_consumption ?? '',
        supplyVal,
        '', // Цена материалов — заполняет контрагент
        '', // Цена работ — заполняет контрагент
        it.id, // якорь для реимпорта
      ])
    }
    const wsSource = XLSX.utils.aoa_to_sheet(sourceRows)
    wsSource['!cols'] = [
      { wch: 8 }, { wch: 10 }, { wch: 60 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 22 },
      { wch: 16 }, { wch: 16 }, { wch: 38, hidden: true },
    ]
    XLSX.utils.book_append_sheet(wb, wsSource, 'Исходный ВОР')

    // ===== Листы 2 и 3: Материалы / Работы (агрегированные по name+unit) =====
    const buildAggregateRows = (type) => {
      const rows = aggregateEstimate(exportItems, type, ratesMap)
      const grandTotal = rows.reduce((s, r) => s + r.total, 0)
      const grandCount = rows.reduce((s, r) => s + r.count, 0)
      const r2 = (v) => Math.round(v * 100) / 100
      if (type === 'materials') {
        const grandSupply = rows.reduce((s, r) => s + (r.supplyCost || 0), 0)
        return [
          ['№', 'Наименование', 'Ед. изм.', 'Объём (сумма)', 'Кол-во позиций', 'Стоимость от снабжения'],
          ...rows.map((r, i) => [i + 1, r.name, r.unit || '', r.total, r.count, r.supplyCost ? r2(r.supplyCost) : '']),
          ['', 'ИТОГО', '', grandTotal, grandCount, r2(grandSupply)],
        ]
      }
      const out = [
        ['№', 'Наименование', 'Ед. изм.', 'Объём (сумма)', 'Кол-во позиций'],
        ...rows.map((r, i) => [i + 1, r.name, r.unit || '', r.total, r.count]),
        ['', 'ИТОГО', '', grandTotal, grandCount],
      ]
      return out
    }

    const materialsRows = buildAggregateRows('materials')
    const wsMaterials = XLSX.utils.aoa_to_sheet(materialsRows)
    wsMaterials['!cols'] = [{ wch: 6 }, { wch: 60 }, { wch: 10 }, { wch: 16 }, { wch: 16 }, { wch: 20 }]
    XLSX.utils.book_append_sheet(wb, wsMaterials, 'Материалы')

    const worksRows = buildAggregateRows('works')
    const wsWorks = XLSX.utils.aoa_to_sheet(worksRows)
    wsWorks['!cols'] = [{ wch: 6 }, { wch: 60 }, { wch: 10 }, { wch: 16 }, { wch: 16 }]
    XLSX.utils.book_append_sheet(wb, wsWorks, 'Работы')

    const tenderLabel = tender?.work_description
      ? `_${tender.work_description.slice(0, 30).replace(/[\\/:*?"<>|]/g, '')}`
      : ''
    const docLabel = docName === 'all' ? 'Объединённый' : docName.replace(/[\\/:*?"<>|]/g, '')
    XLSX.writeFile(wb, `ВОР_${docLabel}${tenderLabel}.xlsx`)
  }

  // Дереву ВОР нужна стабильная ссылка: handleExportEstimate пересоздаётся на каждый рендер страницы, а memo дерева — нет.
  const exportEstimateRef = useRef(handleExportEstimate)
  exportEstimateRef.current = handleExportEstimate
  const exportEstimateDoc = useCallback((docName) => exportEstimateRef.current(docName), [])

  // Даты загрузки КП по каждому участнику. Сначала файлы КП (одним запросом),
  // затем — только для участников без файла — самая свежая строка расценок.
  // Ошибки глушим: подпись «загружено …» вспомогательная и не должна ронять вкладку.
  const loadKpUploadedAt = async (participants) => {
    if (!tenderId || participants.length === 0) return
    const map = {}
    try {
      const { data: files } = await db
        .from('tender_proposal_files')
        .select('counterparty_id, created_at')
        .eq('tender_id', tenderId)
        .eq('file_kind', 'commercial_proposal')
        .order('created_at', { ascending: false })
      for (const f of files || []) {
        if (!map[f.counterparty_id]) map[f.counterparty_id] = f.created_at
      }
      const withoutFile = participants
        .map(p => p.counterparty_id)
        .filter(id => id && !map[id])
      const rows = await Promise.all(withoutFile.map(id =>
        db
          .from('tender_counterparty_proposals')
          .select('counterparty_id, created_at')
          .eq('tender_id', tenderId)
          .eq('counterparty_id', id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
      ))
      for (const r of rows) {
        if (r?.data?.created_at) map[r.data.counterparty_id] = r.data.created_at
      }
    } catch (err) {
      console.warn('Не удалось получить даты загрузки КП:', err.message || err)
    }
    if (activeTenderId.current === tenderId) setKpUploadedAt(map)
  }

  const fetchTenderData = async () => {
    setLoading(true)
    try {
      const { data: tenderData, error: tenderError } = await db
        .from('tenders')
        .select('*, objects(name, status, address, map_link), responsible_contact:contacts!responsible_contact_id(id, full_name, position, phone), winner:counterparties!winner_counterparty_id(id, name, status), tender_winners(counterparty_id, scope_note, counterparties(id, name, status)), cost_plan_responsible:contacts!cost_plan_responsible_id(id, full_name), vor_responsible:contacts!vor_responsible_id(id, full_name), materials_tender:tenders!parent_tender_id(id, status, materials_proposal_deadline, materials_proposal_link, responsible_contact:contacts!responsible_contact_id(id, full_name))')
        .eq('id', tenderId)
        .single()

      if (tenderError) throw tenderError
      // Reverse FK tenders!parent_tender_id возвращается массивом — сводим к одному.
      const normalizedTender = tenderData ? {
        ...tenderData,
        materials_tender: Array.isArray(tenderData.materials_tender)
          ? (tenderData.materials_tender[0] || null)
          : (tenderData.materials_tender || null)
      } : tenderData
      setTender(normalizedTender)
      setNotesDraft(tenderData?.notes || '')

      const { data: counterpartiesData, error: cpError } = await db
        .from('tender_counterparties')
        .select(`
          *,
          counterparties(
            id,
            name,
            work_type,
            inn,
            status,
            counterparty_contacts(id, full_name, position, phone, email)
          )
        `)
        .eq('tender_id', tenderId)
        .order('sort_order', { ascending: true })
        .order('invited_at', { ascending: true })

      if (cpError) throw cpError
      setTenderCounterparties(counterpartiesData || [])
      loadKpUploadedAt(counterpartiesData || [])
    } catch (error) {
      console.error('Ошибка загрузки данных тендера:', error.message)
      alert('Ошибка загрузки данных: ' + error.message)
    } finally {
      setLoading(false)
    }
  }

  const loadAuditLog = async () => {
    try {
      setLoadingAuditLog(true)
      setAuditLogError(null)
      // Постранично — у активного тендера история может перевалить за 1000 записей
      // (потолок PostgREST). Тай-брейк по id: changed_at не уникален.
      const PAGE = 1000
      const rows = []
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db
          .from('tender_audit_log')
          .select('*')
          .eq('tender_id', tenderId)
          .order('changed_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, from + PAGE - 1)
        if (error) throw error
        if (data?.length) rows.push(...data)
        if (!data || data.length < PAGE) break
      }
      setAuditLog(rows)
    } catch (err) {
      console.error('Ошибка загрузки истории тендера:', err.message)
      setAuditLog([])
      setAuditLogError(err.message || 'Не удалось загрузить историю')
    } finally {
      setLoadingAuditLog(false)
    }
  }

  // История вторична: после действий страницы перечитываем её, только если окно уже открывалось.
  const refreshHistory = () => { if (historyLoadedRef.current) loadAuditLog() }

  const handleSaveNotes = async () => {
    if (!tender || !canEditNotes) return
    // Служебные символы из Word/PDF/1С Postgres не принимает (22P05) — чистим до отправки.
    const oldValue = sanitizeUserText(tender.notes) || ''
    const newValue = sanitizeUserText(notesDraft) || ''
    if (oldValue === newValue) return
    try {
      setNotesSaving(true)
      // .select() отличает успешную запись от «0 строк» (истёкшая сессия: запрос уходит
      // как anon, RLS молча отсекает строку, ошибки при этом нет).
      const { data, error } = await db
        .from('tenders')
        .update({ notes: newValue || null })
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

      const role = localStorage.getItem('userRole') || null
      // История вторична: ошибку пишем в консоль, пользователя не тревожим.
      const { error: logError } = await db.from('tender_audit_log').insert([{
        tender_id: tender.id,
        event_type: 'field_updated',
        field_name: 'notes',
        old_value: sanitizeDeep(oldValue) || null,
        new_value: sanitizeDeep(newValue) || null,
        description: 'Изменено: Примечание',
        changed_by_role: role,
        changed_by_name: userProfile?.full_name || null
      }])
      if (logError) console.error('Не удалось записать историю примечания:', describeSupabaseError(logError), logError)

      setTender(prev => prev ? { ...prev, notes: newValue } : prev)
      setNotesDraft(newValue)
      setNotesSavedAt(Date.now())
      refreshHistory()
    } catch (err) {
      // Только исключения фронта — не выдаём их за отказ базы.
      console.error('Непредвиденная ошибка при сохранении примечания:', err)
      alert('Непредвиденная ошибка при сохранении примечания: ' + (err?.message || err))
    } finally {
      setNotesSaving(false)
    }
  }

  // Сводная КП (2.3): ссылка из окошка в строке «Сравнение КП». Запись и история — здесь, окошко (staff/KpSummaryLinkControl) в базу
  // не ходит. Как у примечания: .select('id') отличает запись от «0 строк» (истёкшая сессия: RLS молча отсекает строку), ошибка
  // авторизации — SESSION_EXPIRED_MESSAGE, история вторична (ошибка — в консоль). Реестр, меняя эту ссылку, пишет то же событие
  // (TendersPage: handleUpdateTenderLink). Возвращает { ok, message } — текст показывает окошко, оно остаётся открытым.
  const handleSaveSummaryLink = async (next) => {
    if (!tender) return { ok: false, message: 'Тендер ещё не загружен' }
    const oldValue = sanitizeUserText(tender.summary_proposal_link) || null
    const newValue = sanitizeUserText(next) || null
    if (oldValue === newValue) return { ok: true }
    try {
      const { data, error } = await db
        .from('tenders')
        .update({ summary_proposal_link: newValue })
        .eq('id', tender.id)
        .select('id')
      if (error) {
        console.error('Ошибка сохранения ссылки на сводную КП:', error)
        return {
          ok: false,
          message: isAuthError(error) ? SESSION_EXPIRED_MESSAGE : 'Не удалось сохранить ссылку: ' + describeSupabaseError(error),
        }
      }
      if (!data || data.length === 0) {
        console.warn('Сводная КП: UPDATE не затронул ни одной строки', { tenderId: tender.id })
        return { ok: false, message: 'Ссылка не сохранена: сессия истекла или нет права на правку тендера. Обновите страницу (F5) и повторите.' }
      }
      const role = localStorage.getItem('userRole') || null
      const { error: logError } = await db.from('tender_audit_log').insert([{
        tender_id: tender.id,
        event_type: 'field_updated',
        field_name: 'summary_proposal_link',
        old_value: sanitizeDeep(oldValue),
        new_value: sanitizeDeep(newValue),
        description: 'Изменено: Ссылка на сводную КП',
        changed_by_role: role,
        changed_by_name: userProfile?.full_name || null,
      }])
      if (logError) console.error('Не удалось записать историю ссылки на сводную КП:', describeSupabaseError(logError), logError)
      setTender((prev) => (prev ? { ...prev, summary_proposal_link: newValue } : prev))
      refreshHistory()
      return { ok: true }
    } catch (err) {
      console.error('Непредвиденная ошибка при сохранении ссылки на сводную КП:', err)
      return { ok: false, message: 'Непредвиденная ошибка при сохранении ссылки: ' + (err?.message || err) }
    }
  }

  // Запись в журнал по действию с участником тендера (примечание, смена статуса).
  // Привязка к участнику — внутри JSONB (tc_id), как на странице списка тендеров:
  // отдельной колонки в tender_audit_log нет. История вторична, поэтому ошибку
  // только логируем — основное изменение уже сохранено.
  const logParticipantEvent = async (tenderCounterpartyId, eventType, payload) => {
    try {
      const role = localStorage.getItem('userRole') || null
      const { error } = await db.from('tender_audit_log').insert([{
        tender_id: tenderId,
        event_type: eventType,
        field_name: payload.fieldName,
        old_value: sanitizeDeep({ tc_id: tenderCounterpartyId, cp_name: payload.cpName || null, text: payload.oldText ?? '' }),
        new_value: sanitizeDeep({ tc_id: tenderCounterpartyId, cp_name: payload.cpName || null, text: payload.newText ?? '' }),
        description: sanitizeUserText(payload.description) || null,
        changed_by_role: role,
        changed_by_name: userProfile?.full_name || null,
      }])
      if (error) console.error('Не удалось записать историю по участнику:', describeSupabaseError(error), error)
    } catch (err) {
      console.error('Ошибка записи истории по участнику:', err?.message || err)
    }
  }

  const uniqueAvailableWorkTypes = useMemo(() => [...new Set(
    availableCounterparties
      .flatMap(c => (c.work_type || '').split(',').map(wt => wt.trim()))
      .filter(wt => wt !== '')
  )].sort((a, b) => a.localeCompare(b, 'ru')), [availableCounterparties])

  // task 415: фильтрация по категории ОС/ОГ убрана — только поиск + вид работ.
  const filteredAvailableCounterparties = useMemo(() => availableCounterparties.filter(cp => {
    if (participantWorkTypeFilter) {
      const types = (cp.work_type || '').split(',').map(wt => wt.trim())
      if (!types.includes(participantWorkTypeFilter)) return false
    }
    if (!participantSearchQuery.trim()) return true
    const query = participantSearchQuery.toLowerCase().trim()
    return (
      (cp.name && cp.name.toLowerCase().includes(query)) ||
      (cp.inn && cp.inn.toLowerCase().includes(query)) ||
      (cp.work_type && cp.work_type.toLowerCase().includes(query))
    )
  }), [availableCounterparties, participantWorkTypeFilter, participantSearchQuery])

  // Уже приглашённые в тендер: их показываем в списке с пометкой, но выбрать нельзя.
  const participantAddedIds = useMemo(
    () => new Set(tenderCounterparties.map(tc => tc.counterparty_id)),
    [tenderCounterparties]
  )
  const selectableAvailableCounterparties = useMemo(
    () => filteredAvailableCounterparties.filter(cp => !participantAddedIds.has(cp.id)),
    [filteredAvailableCounterparties, participantAddedIds]
  )

  const closeAddParticipantModal = () => {
    setShowAddParticipantModal(false)
    setParticipantSearchQuery('')
    setParticipantWorkTypeFilter('')
  }

  const handleOpenAddParticipantModal = async () => {
    setShowAddParticipantModal(true)
    setSelectedParticipants(new Set())
    setParticipantSearchQuery('')
    setParticipantWorkTypeFilter('')
    setLoadingCounterparties(true)

    try {
      // Постранично: без пагинации PostgREST режет на 1000 строк и хвост сортировки
      // по названию (буква «Ф» и далее) терялся. Тай-брейк по id — имена неуникальны.
      const PAGE = 1000
      const rows = []
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db
          .from('counterparties')
          .select('id, name, work_type, inn, department')
          .eq('status', 'active')
          .is('deleted_at', null)   // удалённых не предлагаем к приглашению
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1)
        if (error) throw error
        if (data?.length) rows.push(...data)
        if (!data || data.length < PAGE) break
      }

      // Уже добавленных НЕ отфильтровываем — показываем их в списке с пометкой
      // «уже в тендере» (иначе кажется, что контрагент «не находится»).
      setAvailableCounterparties(rows)
    } catch (error) {
      console.error('Ошибка загрузки контрагентов:', error)
      alert('Ошибка загрузки списка контрагентов')
    } finally {
      setLoadingCounterparties(false)
    }
  }

  const handleToggleParticipant = (counterpartyId) => {
    setSelectedParticipants(prev => {
      const newSet = new Set(prev)
      if (newSet.has(counterpartyId)) {
        newSet.delete(counterpartyId)
      } else {
        newSet.add(counterpartyId)
      }
      return newSet
    })
  }

  const handleAddParticipants = async () => {
    if (selectedParticipants.size === 0) {
      alert('Выберите хотя бы одного контрагента')
      return
    }

    try {
      // Новые участники встают в конец списка. Без явного sort_order они брали
      // DEFAULT 0 (миграция 20260731), а у существующих после бэкфилла 10, 20, 30…
      // — и свежедобавленные оказывались первыми.
      // Максимум берём из базы: другой инженер мог переставить участников, пока
      // окно выбора было открыто.
      const { data: lastRow } = await db
        .from('tender_counterparties')
        .select('sort_order')
        .eq('tender_id', tenderId)
        .order('sort_order', { ascending: false })
        .limit(1)
        .maybeSingle()
      const maxOrder = lastRow?.sort_order || 0
      const participantsToAdd = Array.from(selectedParticipants).map((counterpartyId, i) => ({
        tender_id: tenderId,
        counterparty_id: counterpartyId,
        status: 'request_sent',
        sort_order: maxOrder + (i + 1) * 10,
      }))

      const { error } = await db
        .from('tender_counterparties')
        .insert(participantsToAdd)

      if (error) throw error

      const role = localStorage.getItem('userRole') || null
      const logRows = participantsToAdd.map(p => {
        const cp = availableCounterparties.find(c => c.id === p.counterparty_id)
        const name = cp?.name || null
        return {
          tender_id: tenderId,
          event_type: 'participant_added',
          field_name: 'participants',
          old_value: null,
          new_value: { id: p.counterparty_id, name },
          description: `Добавлен участник: ${name || '—'}`,
          changed_by_role: role,
          changed_by_name: userProfile?.full_name || null
        }
      })
      if (logRows.length > 0) {
        await db.from('tender_audit_log').insert(logRows)
      }

      setShowAddParticipantModal(false)
      setSelectedParticipants(new Set())
      setParticipantSearchQuery('')
      fetchTenderData()
      refreshHistory()
      alert(`Добавлено ${participantsToAdd.length} участников`)
    } catch (error) {
      console.error('Ошибка добавления участников:', error)
      alert('Ошибка добавления: ' + error.message)
    }
  }

  // task 427: перетаскивание участника внутри списка (общий порядок со страницей
  // тендеров — сохраняется в tender_counterparties.sort_order).
  const handleReorderParticipant = async (draggedId, targetId, position = 'before') => {
    const pairs = reorderSiblings(tenderCounterparties, draggedId, targetId, position)
    if (!pairs) return
    setTenderCounterparties(prev => prev
      .map(tc => { const p = pairs.find(x => x.id === tc.id); return p ? { ...tc, sort_order: p.sort_order } : tc })
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)))
    try {
      await Promise.all(pairs.map(p =>
        db.from('tender_counterparties').update({ sort_order: p.sort_order }).eq('id', p.id)
      ))
    } catch (err) {
      alert('Не удалось сохранить порядок участников: ' + (err.message || err))
      fetchTenderData()
    }
  }

  const handleUpdateParticipantStatus = async (tenderCounterpartyId, newStatus) => {
    const tc = tenderCounterparties.find(x => x.id === tenderCounterpartyId)
    const oldStatus = tc?.status || 'request_sent'
    const cpName = tc?.counterparties?.name || null
    try {
      const { error } = await db
        .from('tender_counterparties')
        .update({ status: newStatus })
        .eq('id', tenderCounterpartyId)

      if (error) throw error

      // Отметка «КП предоставлено»/«Отказ» — результат работы с подрядчиком.
      // Пишем в журнал, чтобы она была видна в истории тендера и в отчёте
      // «Работа инженеров» (раньше смена статуса нигде не фиксировалась).
      if (oldStatus !== newStatus) {
        await logParticipantEvent(tenderCounterpartyId, 'participant_status', {
          fieldName: 'participant_status',
          cpName,
          oldText: PARTICIPANT_STATUS_LABEL[oldStatus] || oldStatus,
          newText: PARTICIPANT_STATUS_LABEL[newStatus] || newStatus,
          description: `Статус участника${cpName ? ` (${cpName})` : ''}: ${PARTICIPANT_STATUS_LABEL[oldStatus] || oldStatus} → ${PARTICIPANT_STATUS_LABEL[newStatus] || newStatus}`,
        })
      }

      setTenderCounterparties(prev =>
        prev.map(tc =>
          tc.id === tenderCounterpartyId
            ? { ...tc, status: newStatus }
            : tc
        )
      )
      refreshHistory()
    } catch (error) {
      console.error('Ошибка обновления статуса:', error)
      alert('Ошибка обновления статуса: ' + error.message)
    }
  }

  const handleUpdateParticipantNotes = async (tenderCounterpartyId, notes) => {
    // Только для чтения (руководитель строительства в ОС) — не пишем.
    if (!canEditNotes) return
    const cleanNotes = sanitizeUserText(notes) || ''
    const tc = tenderCounterparties.find(x => x.id === tenderCounterpartyId)
    const oldNotes = sanitizeUserText(tc?.notes || '') || ''
    const cpName = tc?.counterparties?.name || null
    try {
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
        return
      }
      if (!data || data.length === 0) {
        console.warn('Примечание участника: UPDATE не затронул ни одной строки', { tenderCounterpartyId })
        alert('Примечание не сохранено: строка участника недоступна. Обычно это истёкшая сессия или удалённый участник — обновите страницу (F5) и повторите.')
        return
      }

      // Тот же формат записи, что на странице списка тендеров: привязка к участнику
      // живёт внутри JSONB (tc_id), ключ текста — text.
      if (cleanNotes !== oldNotes) {
        await logParticipantEvent(tenderCounterpartyId, 'field_updated', {
          fieldName: 'participant_notes',
          cpName,
          oldText: oldNotes,
          newText: cleanNotes,
          description: cpName ? `Примечание участника: ${cpName}` : 'Примечание участника',
        })
      }

      setTenderCounterparties(prev =>
        prev.map(tc =>
          tc.id === tenderCounterpartyId ? { ...tc, notes: cleanNotes } : tc
        )
      )
      refreshHistory()
    } catch (err) {
      console.error('Непредвиденная ошибка при сохранении примечания участника:', err)
      alert('Непредвиденная ошибка при сохранении примечания: ' + (err?.message || err))
    }
  }

  if (loading) {
    return <div className="loading">Загрузка...</div>
  }

  // Скоуп по объекту: руководитель, привязанный к объекту, не видит чужой тендер
  // даже по прямой ссылке.
  if (tender && scopedObjectIds.length > 0 && !scopedObjectIds.includes(tender.object_id)) {
    return (
      <AccessDenied
        title="Тендер недоступен"
        message="Этот тендер относится к другому объекту, вне вашего доступа. Обратитесь к администратору, если нужен доступ."
        backTo="/tenders"
      />
    )
  }

  if (!tender) {
    return (
      <div className="tender-detail-page">
        <div className="error-message">Тендер не найден</div>
        <button className="btn-secondary" onClick={() => navigate(-1)}>
          Назад
        </button>
      </div>
    )
  }

  // Вид экрана — из модели (путь, сведения, отсчёт до окончания тендера, строки архива).
  const view = toTenderView(tender, {
    audience: 'staff', packageDocCount, vorRdDocCount: vorRdCounts.total, canEditPackage: canEditTenders, hasContractTemplate: !!contractTemplate,
  })
  // Карточки документов по разделам (одна лёгкая выборка при открытии): слова «ТЗ · График · БСМ» в сводке пакета, счётчики
  // подвкладок (пакета и «Прочие документы» анализа) и «Прочие документы тендера (N)». Итоговая карточка до «Завершен» считается
  // в «Прочих», после — нет.
  const tenderCompleted = tender.status === 'Завершен'
  const docCounts = docSectionCounts(tenderDocsBrief, { includeFinal: !tenderCompleted })
  const summaries = tabSummaries({
    estimateCount: editorReady?estimateItems.length:null,
    live: liveSummary && !liveRead.error ? liveCounts(liveSummary,liveRead.now) : null,
    rdCount: vorRdCounts.rd,
    vorFilesCount: vorRdCounts.vor,
    docSections: docCounts,
    costPlanText: phaseSummaryText(view.costPlan.statusText),
    kpCount: proposalsCount ?? Object.keys(kpUploadedAt).length,
    hasSummaryLink: !!tender.summary_proposal_link,
    participants: tenderCounterparties,
  })
  const supplyShown = activeTab === 'anl' && activeSub === 'mats'
  const worksShown = activeTab === 'anl' && activeSub === 'works'
  const subCounts = {
    pkg: { vor: estimateItems.length, rd: vorRdCounts.rd, tz: docCounts.tz, graph: docCounts.schedule, bsm: docCounts.bsm },
    anl: { works: vorWorksCount, mats: supplyPositions ?? vorMaterialsCount, docs: docCounts.analysis },
  }

  // История — окном: при первом открытии грузится, после действий страницы перечитывается, если окно уже открывалось.
  const openHistory = () => {
    setHistoryOpen(true)
    if (!historyLoadedRef.current) {
      historyLoadedRef.current = true
      loadAuditLog()
    }
  }

  // «Документы (N)» архивной строки: файлы пакета и «ВОРы и РД» (РД, ВОР, прежние файлы) — окнами со списками файлов.
  const openArchiveDocs = (row) => {
    if (row.docs?.action === 'package') setPackageDocsModalOpen(true)
    else if (row.docs?.action === 'vorrd') setVorRdDocsModalOpen(true)
  }

  // ── Содержимое вкладок: разметку рисуют разделы (tender-screen/staff), страница отдаёт данные, обработчики и права ──
  const docsProps = { version: tenderDocsVersion, onChange: bumpTenderDocs, sectionsSupported: docSectionsSupported }
  const renderers = {
    pkg: (sub) => (
      <TenderPackageSection
        sub={sub}
        tenderId={tenderId}
        canEdit={canEditTenders}
        live={liveAllowed ? { summary:liveSummary, now:liveRead.now, loading:liveRead.loading, error:liveRead.error, reload:liveRead.reload,
          selectedSlotId, onSelectSlot:selectLiveSlot, loadedVersions:liveLoadedVersions, canPrices:canLivePrices, canEdit:canLiveEdit, canLoad:canEditTenders&&editorReady&&editor.snapshot.versioned, accessKey:liveAccessKey,
          onLoadPending:()=>{if(activeTenderId.current===tenderId){estimateRequest.current++;setEditorStatus('writing')}},
          onLoadFailed:err=>{if(activeTenderId.current===tenderId){if(err?.status===409)return fetchEstimateItems();setEditorStatus('error')}},
          loadVersions:()=>{if(!editorReady) throw new Error('Текущий состав не подтверждён'); return editor.snapshot.versions}, onLoaded:refreshLoadedVor, onPublished:refreshPublishedVor } : null}
        vor={{
          items: estimateItems,
          docNames:editorDocNames,
          selectedDoc: selectedDocName,
          onSelectDoc: selectManualVor,
          shown: currentEstimate,
          preview: parsedEstimate,
          collapsed: collapsedSections,
          onToggleSection: toggleSection,
          canCollapse: estimateSectionKeys.length > 0,
          onCollapseAll: collapseAllSections,
          onExpandAll: expandAllSections,
          onExport: editorReady?exportEstimateDoc:null,
          confirmed:editorReady,
          hasVersions:editorReady&&editor.snapshot.docs.length>0,
          onClear: handleClearEstimate,
          fileRef: estimateFileRef,
          onFileSelect: handleEstimateFileSelect,
          onCancelPreview: () => { setParsedEstimate(null); setPendingWorkbook(null) },
          onSave: handleSaveEstimate,
          saving: estimateSaving,
          filesCount: vorRdCounts.vor,
          onFilesChange: refreshVorDocCount,
          filesToken: vorRdFilesVersion,
          onFilesUploaded: handleVorFilesUploaded,
          onLoadFromFile: handleLoadVorPositions,
          importHint: vorImportHint,
          onDismissHint: () => setVorImportHint(null),
        }}
        rd={{ onChange: refreshVorDocCount, refreshToken: vorRdFilesVersion }}
        docs={docsProps}
      />
    ),
    anl: (sub) => <TenderAnalysisSection sub={sub} costPlan={view.costPlan} tenderId={tenderId} canEdit={canEditTenders} docs={docsProps} />,
    kp: () => (
      <TenderProposalsSection
        tenderId={tenderId}
        canEdit={canEditTenders}
        status={tender.status}
        summary={{
          link: tender.summary_proposal_link,
          // Ссылка и итоговый документ правятся с правом «Тендеров»; удалённый тендер — только чтение, как кнопки правки экрана.
          canEdit: canEditTenders && !tender.deleted_at,
          onSave: handleSaveSummaryLink,
        }}
        docs={{ ...docsProps, count: docCounts.other }}
        other={{
          open: otherDocsOpen,
          mounted: otherDocsMounted,
          onToggle: (open) => {
            setOtherDocsOpen(open)
            if (open) setOtherDocsMounted(true)
          },
        }}
        compare={{
          estimateItems: keptItems,
          confirmed: !!keptSnapshot,
          blocked: panelsBlocked,
          allEstimateItems: keptAllItems,
          docNames: keptDocNames,
          tenderCounterparties,
          onCountChange: setProposalsCount,
          supplyRatesMap,
        }}
      />
    ),
    part: () => (
      <TenderParticipantsSection
        participants={tenderCounterparties}
        tender={tender}
        tenderId={tenderId}
        kpUploadedAt={kpUploadedAt}
        canEdit={canEditTenders}
        hideNotes={hideNotes}
        canEditNotes={canEditNotes}
        onInvite={handleOpenAddParticipantModal}
        onStatus={handleUpdateParticipantStatus}
        onNotes={handleUpdateParticipantNotes}
        onNotesDraft={(id, value) => setTenderCounterparties(prev => prev.map(item => item.id === id ? { ...item, notes: value } : item))}
        onReorder={handleReorderParticipant}
      />
    ),
  }
  const tabs = STAFF_TABS.map((def) => ({
    key: def.key,
    title: def.title,
    icon: TAB_ICONS[def.key],
    summary: summaries[def.key],
    subs: def.subs.map((sub) => {
      const count = subCounts[def.key]?.[sub.key]
      return { ...sub, icon: SUB_ICONS[sub.key], count: count > 0 ? count : '' }
    }),
    archive: view.archive[def.key] || [],
    render: renderers[def.key],
  }))

  // После первой готовности состава панели «Материалы» и «Работы» не размонтируются при чтении и записи ВОР (прежний
  // подтверждённый состав); при сбое чтения они заблокированы с пояснением, но ввод в них сохраняется.
  const keptPane = (pane) => (
    <>
      {panelsBlocked && <div className="lv-note" role="status">Состав ВОР не подтверждён — таблица недоступна до повторного чтения.</div>}
      <div className="tsc-kept-pane" style={{ display: 'contents' }} inert={panelsBlocked ? '' : undefined} aria-busy={panelsBlocked || undefined}>{pane}</div>
    </>
  )

  // Таблица расценки снабжения: после первого открытия подвкладки «Материалы» остаётся смонтированной (скрытой) — возврат
  // на неё не грузит всё заново и не теряет незаконченный ввод (см. keepAlive экрана).
  const supplyNode = !keptSnapshot ? <div className="lv-note">Состав ВОР не подтверждён</div> : keptPane(
    <TenderMaterialsPane
      tenderId={tenderId}
      estimateItems={keptItems}
      estimateConfirmed={!panelsBlocked}
      active={supplyShown}
      onRatesChange={onSupplyRates}
      onCounts={setSupplyPositions}
      refreshToken={supplyRefreshToken}
      excelImport={canEditTenders ? { onImport: startSupplyExcelImport } : null}
      fileRef={supplyFileRef}
      onFileSelect={handleSupplyRatesFileSelect}
    />
  )

  // Расценка работ: после первого открытия подвкладки «Работы» остаётся смонтированной (скрытой), как «Материалы». Правка — только
  // «Тендеры» с правом правки и неудалённый тендер; «Тендеры на материалы» цен работ не дают.
  const worksNode = !keptSnapshot ? <div className="lv-note">Состав ВОР не подтверждён</div> : keptPane(
    <TenderWorksPane tenderId={tenderId} estimateItems={keptItems} tender={tender} editable={canEditTenders && !tender.deleted_at} active={worksShown} />
  )

  // Заметки: примечание тендера в шапке — как раньше (с «Сохранено»), без права правки — только чтение. Поле — от 4 строк,
  // растёт по тексту до 12 строк, дальше прокрутка (TenderScreen.css).
  const notes = (
    <div className="tender-notes">
      <div className="tender-notes-header">
        <span className="info-label"><IconComment size={14} /> Примечание</span>
        {notesSaving && <span className="tender-notes-status">Сохранение…</span>}
        {!notesSaving && notesSavedAt && (Date.now() - notesSavedAt < 2500) && (
          <span className="tender-notes-status saved">Сохранено</span>
        )}
      </div>
      <textarea
        className="tender-notes-textarea"
        value={notesDraft}
        onChange={(e) => setNotesDraft(e.target.value)}
        onBlur={handleSaveNotes}
        placeholder={canEditNotes ? 'Ход переговоров, особые условия, риски, договорённости…' : 'Примечание не заполнено'}
        aria-label="Примечание"
        rows={4}
        readOnly={!canEditNotes}
        disabled={!canEditNotes}
      />
    </div>
  )

  const actions = (
    <>
      {canEditTenders && !tender.deleted_at && (
        <button
          type="button"
          className="tsc-ibtn"
          // Форма со всеми полями — в реестре раздела; после сохранения или отмены реестр вернёт сюда.
          onClick={() => navigate(view.editPath)}
          title="Редактировать все данные тендера"
          aria-label="Редактировать"
        >
          <IconPencil size={16} />
        </button>
      )}
      <button
        ref={historyBtnRef}
        type="button"
        className="tsc-ibtn"
        onClick={openHistory}
        title="История изменений"
        aria-label="История"
        aria-haspopup="dialog"
      >
        <IconHistory size={16} />
      </button>
    </>
  )

  return (
    <TenderScreen
      view={view}
      marks={<TenderRestartHeaderMark tender={tender} />}
      links={<TenderDocLinks tender={tender} />}
      actions={actions}
      notes={<>{notes}{!editorReady && <div className="lv-alert" role={editor?.status==='error'?'alert':'status'}>{editor?.status==='error'?'Текущий состав ВОР не подтверждён: не удалось перечитать.':editor?.status==='writing'?'Выполняется запись состава ВОР…':'Чтение текущего состава ВОР…'} {editor?.status==='error'&&<button className="btn-secondary btn-sm" onClick={fetchEstimateItems}>Повторить чтение</button>}</div>}</>}
      tabs={tabs}
      active={{ tab: activeTab, sub: activeSub }}
      onTab={setTab}
      onSub={setSub}
      keepAlive={[
        { tab: 'anl', sub: 'works', mounted: worksOpenedFor === tenderId || worksShown, node: worksNode },
        { tab: 'anl', sub: 'mats', mounted: supplyOpenedFor === tenderId || supplyShown, node: supplyNode },
      ]}
      onArchiveDocs={openArchiveDocs}
    >
    {/* Modal: добавление участников */}
    {showAddParticipantModal && (
      <div className="modal-overlay">
        <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '900px', maxHeight: '85vh' }}>
          <div className="modal-header">
            <h3>Выбрать контрагентов для приглашения в тендер</h3>
            <button className="modal-close" onClick={closeAddParticipantModal}>×</button>
          </div>

          <div style={{ padding: '1.5rem' }}>
            {loadingCounterparties ? (
              <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                Загрузка списка контрагентов...
              </p>
            ) : (
              <>
                <div style={{ marginBottom: '1rem' }}>
                  <input
                    type="text"
                    placeholder="🔍 Поиск по названию, виду работ, ИНН..."
                    value={participantSearchQuery}
                    onChange={(e) => setParticipantSearchQuery(e.target.value)}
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
                    {uniqueAvailableWorkTypes.length > 0 && (
                      <FilterDropdown
                        label="Вид работ"
                        value={participantWorkTypeFilter}
                        onChange={(v) => setParticipantWorkTypeFilter(v)}
                        options={[
                          { value: '', label: 'Все виды работ' },
                          ...uniqueAvailableWorkTypes.map(wt => ({ value: wt, label: wt })),
                        ]}
                        searchable
                        searchPlaceholder="Поиск вида работ…"
                        allLabel="Все виды работ"
                      />
                    )}
                  </div>
                </div>

                {availableCounterparties.length === 0 ? (
                  <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                    Нет активных контрагентов
                  </p>
                ) : filteredAvailableCounterparties.length === 0 ? (
                  <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '3rem' }}>
                    Контрагенты не найдены по заданным критериям
                  </p>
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
                                checked={selectableAvailableCounterparties.length > 0 && selectableAvailableCounterparties.every(cp => selectedParticipants.has(cp.id))}
                                disabled={selectableAvailableCounterparties.length === 0}
                                onChange={(e) => {
                                  setSelectedParticipants(prev => {
                                    const newSet = new Set(prev)
                                    if (e.target.checked) {
                                      selectableAvailableCounterparties.forEach(cp => newSet.add(cp.id))
                                    } else {
                                      selectableAvailableCounterparties.forEach(cp => newSet.delete(cp.id))
                                    }
                                    return newSet
                                  })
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
                          {filteredAvailableCounterparties.map((cp) => {
                            const isAdded = participantAddedIds.has(cp.id)
                            return (
                            <tr
                              key={cp.id}
                              style={{
                                cursor: isAdded ? 'default' : 'pointer',
                                opacity: isAdded ? 0.55 : 1,
                                backgroundColor: !isAdded && selectedParticipants.has(cp.id) ? 'var(--hover-bg, #f0f9ff)' : ''
                              }}
                              onClick={() => { if (!isAdded) handleToggleParticipant(cp.id) }}
                              onMouseEnter={(e) => {
                                if (!isAdded && !selectedParticipants.has(cp.id)) {
                                  e.currentTarget.style.backgroundColor = 'var(--hover-bg, #f9fafb)'
                                }
                              }}
                              onMouseLeave={(e) => {
                                if (!isAdded && !selectedParticipants.has(cp.id)) {
                                  e.currentTarget.style.backgroundColor = ''
                                }
                              }}
                            >
                              <td onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={!isAdded && selectedParticipants.has(cp.id)}
                                  disabled={isAdded}
                                  onChange={() => { if (!isAdded) handleToggleParticipant(cp.id) }}
                                  style={{ cursor: isAdded ? 'default' : 'pointer' }}
                                />
                              </td>
                              <td style={{ fontWeight: 500 }}>
                                {cp.name}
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
                                {cp.work_type ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                                    {cp.work_type.split(',').map((wt, i) => (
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
                        {selectedParticipants.size > 0 && (
                          <span>Выбрано: <strong>{selectedParticipants.size}</strong></span>
                        )}
                      </div>
                      <button
                        onClick={handleAddParticipants}
                        disabled={selectedParticipants.size === 0}
                        style={{
                          backgroundColor: selectedParticipants.size > 0 ? 'var(--primary-color)' : '#9ca3af',
                          color: 'white',
                          border: 'none',
                          borderRadius: '8px',
                          padding: '0.75rem 2rem',
                          cursor: selectedParticipants.size > 0 ? 'pointer' : 'not-allowed',
                          fontSize: '1rem',
                          fontWeight: '600',
                          transition: 'all 0.2s',
                          boxShadow: selectedParticipants.size > 0 ? '0 4px 6px rgba(0, 0, 0, 0.1)' : 'none'
                        }}
                        onMouseEnter={(e) => {
                          if (selectedParticipants.size > 0) {
                            e.target.style.transform = 'scale(1.05)'
                            e.target.style.boxShadow = '0 6px 8px rgba(0, 0, 0, 0.15)'
                          }
                        }}
                        onMouseLeave={(e) => {
                          e.target.style.transform = 'scale(1)'
                          if (selectedParticipants.size > 0) {
                            e.target.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)'
                          }
                        }}
                      >
                        ✓ Пригласить выбранных ({selectedParticipants.size})
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    )}

    {/* task 259: модал параметров импорта сметы */}
    {showEstimateModal && (
      <div className="modal-overlay">
        <div className="modal vor-import-modal" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3>Импорт ВОР</h3>
            <button
              className="modal-close"
              onClick={() => { setShowEstimateModal(false); setPendingWorkbook(null) }}
            >×</button>
          </div>
          <form
            onSubmit={(e) => { e.preventDefault(); handleParseEstimate() }}
            className="vor-import-form"
          >
            {/* task 348: имя ВОРа — обязательное. На один тендер можно
                загрузить несколько документов (Электрика, ОВ, ВК и т.п.). */}
            <div className="vor-import-field">
              <label>Название документа (системы) <span style={{ color: '#dc2626' }}>*</span></label>
              <input
                type="text"
                value={estDocName}
                onChange={(e) => setEstDocName(e.target.value)}
                placeholder="Например: Электрика, ОВ, ВК, Слаботочные системы"
                required
              />
              {editorDocNames.includes((estDocName || '').trim()) && (
                <small style={{ color: '#dc2626', fontSize: '0.75rem', marginTop: '0.25rem' }}>
                  ⚠ ВОР с таким названием уже есть — будет заменён. Если на него есть КП, прежний состав сохранится версией вместе с КП.
                </small>
              )}
            </div>

            {/* Лист + диапазон строк — в одну линию */}
            <div className="vor-import-row">
              {estSheetNames.length > 1 && (
                <div className="vor-import-field" style={{ flex: 2 }}>
                  <label>Лист Excel</label>
                  <select
                    value={estSelectedSheet}
                    onChange={(e) => {
                      const name = e.target.value
                      setEstSelectedSheet(name)
                      const autoEnd = detectEstimateEndRow(pendingWorkbook?.Sheets?.[name])
                      setEstEndRow(autoEnd)
                      setEstEndAuto(!!autoEnd)
                    }}
                  >
                    {estSheetNames.map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
              )}
              <div className="vor-import-field">
                <label>Со строки</label>
                <input
                  type="number" min="1" value={estStartRow}
                  onChange={(e) => setEstStartRow(e.target.value)}
                  placeholder="2"
                />
              </div>
              <div className="vor-import-field">
                <label>По строку</label>
                <input
                  type="number" min="1" value={estEndRow}
                  onChange={(e) => { setEstEndRow(e.target.value); setEstEndAuto(false) }}
                  placeholder="Все"
                />
                {estEndAuto && (
                  <small style={{ color: 'var(--primary-color)', fontSize: '0.7rem', marginTop: '0.25rem', display: 'block' }}>
                    авто: до строки «Итого»
                  </small>
                )}
              </div>
            </div>

            {/* task 345: сопоставление полей со столбцами Excel */}
            <div className="vor-import-section">
              <div className="vor-import-section-head">
                <span className="vor-import-section-title">Сопоставление столбцов</span>
                <button
                  type="button"
                  className="vor-import-reset"
                  onClick={resetEstColumnMap}
                  title="Сбросить к A/B/C/D/E/F"
                >Сбросить</button>
              </div>
              <p className="vor-import-hint">
                Выберите, из какого столбца Excel брать значение для каждого поля.
                Если задан общий «Объём» вместо раздельных — тип позиции определяется по
                коду (Р → работа, иначе материал).
              </p>
              <div className="vor-column-map-grid">
                {VOR_COLUMN_FIELDS.map(f => (
                  <label key={f.key} className="vor-column-map-row">
                    <span className="vor-column-map-label">{f.label}</span>
                    <select
                      className="vor-column-map-select"
                      value={estColumnMap[f.key] ?? ''}
                      onChange={(e) => updateEstColumnMap(f.key, e.target.value)}
                    >
                      <option value="">— не использовать</option>
                      {Array.from({ length: VOR_COLUMN_CHOICES_COUNT }, (_, idx) => {
                        const letter = XLSX.utils.encode_col(idx)
                        const preview = estColumnPreviews[idx]
                        return (
                          <option key={idx} value={idx}>
                            {letter}{preview ? ` — ${preview}` : ''}
                          </option>
                        )
                      })}
                    </select>
                  </label>
                ))}
              </div>
            </div>

            <div className="vor-import-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => { setShowEstimateModal(false); setPendingWorkbook(null) }}
              >
                Отмена
              </button>
              <button type="submit" className="btn-primary">Распознать</button>
            </div>
          </form>
        </div>
      </div>
    )}

    {/* task 405: конфиг-модалка — выбор листа, диапазона и столбцов перед распознаванием (общее окно с расценкой работ) */}
    {supplyConfig && (
      <PriceSheetConfigDialog
        title={`Импорт расценок снабжения — «${supplyConfig.docName}»`}
        config={supplyConfig}
        onChange={setSupplyConfig}
        onCancel={() => setSupplyConfig(null)}
        onConfirm={buildSupplyImportReport}
      />
    )}

    {/* task 398: отчёт по импорту расценок снабжения с разрешением конфликтов */}
    {supplyImportReport && (
      <div className="modal-overlay">
        <div className="modal supply-import-modal" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3>Расценки снабжения — «{supplyImportReport.docName}»</h3>
            <button className="modal-close" onClick={cancelSupplyImport}>×</button>
          </div>
          <div className="supply-import-body">
            <p className="supply-import-file">
              Файл: <strong>{supplyImportReport.fileName}</strong> · найдено позиций: {supplyImportReport.totalParsed}
            </p>
            <div className="supply-import-stats">
              <div className="supply-stat new">
                <span className="supply-stat-value">{supplyImportReport.newItems.length}</span>
                <span className="supply-stat-label">Новых</span>
              </div>
              <div className="supply-stat same">
                <span className="supply-stat-value">{supplyImportReport.sameItems.length}</span>
                <span className="supply-stat-label">Без изменений</span>
              </div>
              <div className="supply-stat conflict">
                <span className="supply-stat-value">{supplyImportReport.conflictItems.length}</span>
                <span className="supply-stat-label">Требуют решения</span>
              </div>
            </div>

            {supplyImportReport.newItems.length > 0 && (
              <div className="supply-import-section">
                <h4>Новые расценки ({supplyImportReport.newItems.length})</h4>
                <p className="supply-import-hint">Будут добавлены автоматически.</p>
                <div className="supply-new-list">
                  {supplyImportReport.newItems.slice(0, 6).map((it, idx) => (
                    <div key={idx} className="supply-new-row">
                      <span className="supply-new-name" title={it.material_name}>{it.material_name}</span>
                      <span className="supply-new-price">{fmtMoney(it.supply_price)}</span>
                    </div>
                  ))}
                  {supplyImportReport.newItems.length > 6 && (
                    <div className="supply-more">…и ещё {supplyImportReport.newItems.length - 6}</div>
                  )}
                </div>
              </div>
            )}

            {supplyImportReport.conflictItems.length > 0 && (
              <div className="supply-import-section">
                <h4>Изменение цены ({supplyImportReport.conflictItems.length})</h4>
                <div className="supply-conflict-bulk">
                  <button className="btn-secondary btn-sm" onClick={() => supplyDecideAll('update')}>
                    Обновить все
                  </button>
                  <button className="btn-secondary btn-sm" onClick={() => supplyDecideAll('keep')}>
                    Оставить все
                  </button>
                </div>
                <div className="supply-conflict-list">
                  <div className="supply-conflict-row supply-conflict-head">
                    <span className="sc-name">Наименование</span>
                    <span className="sc-old">Текущая</span>
                    <span className="sc-new">Новая</span>
                    <span className="sc-diff">Разница</span>
                    <span className="sc-act">Действие</span>
                  </div>
                  {supplyImportReport.conflictItems.map((it, idx) => (
                    <div key={idx} className={`supply-conflict-row ${supplyConflictDecisions[idx]}`}>
                      <span className="sc-name" title={it.material_name}>{it.material_name}</span>
                      <span className="sc-old">{fmtMoney(it.existingPrice)}</span>
                      <span className="sc-new">{fmtMoney(it.newPrice)}</span>
                      <span className={`sc-diff ${it.difference > 0 ? 'up' : 'down'}`}>
                        {it.difference > 0 ? '+' : ''}{fmtMoney(it.difference)}
                        <small> ({it.percentDiff > 0 ? '+' : ''}{it.percentDiff.toFixed(1)}%)</small>
                      </span>
                      <span className="sc-act">
                        <label className={supplyConflictDecisions[idx] === 'keep' ? 'selected' : ''}>
                          <input
                            type="radio"
                            name={`sc-${idx}`}
                            checked={supplyConflictDecisions[idx] === 'keep'}
                            onChange={() => setSupplyDecision(idx, 'keep')}
                          />Оставить
                        </label>
                        <label className={supplyConflictDecisions[idx] === 'update' ? 'selected' : ''}>
                          <input
                            type="radio"
                            name={`sc-${idx}`}
                            checked={supplyConflictDecisions[idx] === 'update'}
                            onChange={() => setSupplyDecision(idx, 'update')}
                          />Обновить
                        </label>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="supply-import-actions">
            <button className="btn-secondary" onClick={cancelSupplyImport} disabled={supplyImporting}>
              Отмена
            </button>
            <button className="btn-primary" onClick={handleConfirmSupplyImport} disabled={supplyImporting}>
              {supplyImporting ? 'Применение…' : 'Применить'}
            </button>
          </div>
        </div>
      </div>
    )}

    {/* task 397: документы «Тендерный пакет» */}
    {packageDocsModalOpen && (
      <VorDocsModal
        tenderId={tenderId}
        title="Документы тендерного пакета"
        category="tender_package"
        tenderType={tender?.tender_type || 'main'}
        viewOnly={!!contractTemplate && !canEditTenders && !(packageDocCount > 0) && !tender?.tender_package_link}
        onClose={() => setPackageDocsModalOpen(false)}
        onChange={refreshPackageDocCount}
      />
    )}

    {/* Строка архива «ВОРы и РД»: файлы РД, ВОР и загруженные ранее — списками (загрузка — в подвкладках «РД» и «Файлы ВОР») */}
    {vorRdDocsModalOpen && (
      <VorDocsModal
        tenderId={tenderId}
        title="Документы ВОР и РД"
        categories={[
          { category: RD_CATEGORY, title: 'Рабочая документация (РД)' },
          { category: VOR_STATEMENT_CATEGORY, title: 'Ведомости объёмов работ (ВОР)', versions: true },
          ...(vorRdCounts.legacy > 0 ? [{ category: LEGACY_VOR_CATEGORY, title: 'Загружены ранее' }] : []),
        ]}
        onClose={() => setVorRdDocsModalOpen(false)}
        onChange={() => { refreshVorDocCount(); setVorRdFilesVersion((v) => v + 1) }}
      />
    )}

      <TenderHistoryDialog
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        anchorRef={historyBtnRef}
        events={auditLog}
        loading={loadingAuditLog}
        error={auditLogError}
      />
    </TenderScreen>
  )
}

export default TenderDetailPage
