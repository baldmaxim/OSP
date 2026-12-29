import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Link, useLocation, useParams, useNavigate } from 'react-router-dom'
import { db, signal } from '../api'
import { useRole } from '../contexts/RoleContext'
import { formatMoney } from '../utils/estimateImport'
import {
  DOC_TYPE,
  DOC_TYPE_LABEL,
  DOC_TYPE_SHORT,
  OVERRIDABLE_FIELD_LABEL,
  branchAmount,
  buildDocIndex,
  contractActualAmount,
  currentTerms,
  effectiveDocumentAmount,
  flattenTree,
  hasAppliedPsdc,
  isAmendment,
  planAmendment,
} from '../utils/contractAmendments'
import { docIdLabel, labelDocIds } from '../utils/contractDocId'
import S3DocumentList from '../components/S3DocumentList'
import ContractClausesTab from '../components/ContractClausesTab'
import AccessDenied from '../components/AccessDenied'
import PsdcPanel from '../components/psdc/PsdcPanel'
import FolderPathCell from '../components/FolderPathCell'
import SignalLinkCell from '../components/SignalLinkCell'
import SignalPathRow from '../components/SignalPathRow'
import SignalReviewDialog from '../components/SignalReviewDialog'
import LarixLinkCell from '../components/LarixLinkCell'
import ConceptAgreementCell from '../components/ConceptAgreementCell'
import DocPathsPopover from '../components/DocPathsPopover'
import ContractLawyerTab from '../components/contracts/ContractLawyerTab'
import { LARIX_LINK_FIELD, LARIX_LINK_LABEL, LARIX_NAME, isInLarix, larixLink } from '../utils/contractLarix'
import { formatPercent, gpMarkup } from '../utils/contractAmounts'
import { matchNotice, softWarningText } from '../utils/signalReview'
import { docTender, tenderTitle } from '../utils/contractTender'
import { CONTRACTS_REGISTRY_PATH } from '../utils/contractsHub'
import { contractLawyerName } from '../utils/contractLawyer'
import { kindLabel } from '../utils/contractNumbering'
import { STATUS_CLASS, STATUS_LABEL } from '../utils/contractStatus'
import { logContractEvent, saveContractField } from '../services/contractFields'
import { fetchOspLawyers, employeesById } from '../services/employees'
import '../components/ContractRegistry.css'
import '../components/contracts/ContractCard.css'

// Понятийные соглашения — файлы договора в s3_documents (ConceptAgreementCell).
const CONCEPT_DOC_COLUMNS = 'id, owner_id, file_name, s3_key, mime_type, size_bytes, created_at'

const EVENT_LABEL = {
  created: '🆕 Создание',
  status_changed: '🔄 Смена статуса',
  field_updated: '✏️ Изменение полей',
  soft_deleted: '🗑️ В корзину',
  restored: '↩ Восстановление',
  psdc_imported: '📊 Импорт ПСДЦ',
  psdc_approved: '✅ Утверждение ПСДЦ',
  psdc_uploaded: 'ПСДЦ: загрузка',
  psdc_validated: 'ПСДЦ: проверка',
  psdc_applied: 'ПСДЦ: применение',
  psdc_upload_cancelled: 'ПСДЦ: отмена загрузки',
  psdc_deleted: 'ПСДЦ: удаление',
  psdc_exported: 'ПСДЦ: экспорт',
  advance_updated: '💸 График авансирования',
}

const TABS = [
  { key: 'info', label: 'Информация' },
  { key: 'lawyer', label: 'Работа юриста' },
  { key: 'psdc', label: 'ПСДЦ / ВОР' },
  { key: 'advances', label: 'Авансирование' },
  { key: 'clauses', label: 'Согласование' },
  { key: 'documents', label: 'Документы' },
  { key: 'history', label: 'История' },
]

// Страница — тонкая обёртка: вид документа пересоздаётся при каждой смене contractId (key). Переход по ссылкам дерева ДС,
// «Основной договор», «Изменяемый документ» и «изм. ДС» держит ту же страницу маршрута /contracts/:contractId, и без key у
// карточки другого документа остались бы чужие сообщение о сверке Signal, окно сверки и окно правки путей с набранным текстом,
// счётчики запросов и открытая вкладка, а ответы запросов предыдущего документа ложились бы в новый.
function ContractDetailPage() {
  const { contractId } = useParams()
  return <ContractDetailView key={contractId} contractId={contractId} />
}

function ContractDetailView({ contractId }) {
  const navigate = useNavigate()
  const location = useLocation()
  // Пришли из реестра: его ссылки несут state { fromRegistry: true } (глубина — число записей истории до реестра: у первой карточки 1).
  // Ссылки внутри карточек (дерево ДС, «Основной договор», «Изменяемый документ», источник условия) передают признак дальше с глубиной
  // на единицу больше, чтобы «←» вернулась в реестр на нужное число записей назад, а не открыла чистый реестр новой записью.
  const depthState = Number(location.state?.depth)
  const registryDepth = location.state?.fromRegistry ? (Number.isInteger(depthState) && depthState >= 1 && depthState <= 100 ? depthState : 1) : 0
  const cardLinkState = registryDepth ? { fromRegistry: true, depth: registryDepth + 1 } : undefined
  const { userProfile, canEdit, scopedObjectIds } = useRole()
  // Руководитель строительства (привязан к объекту) не видит примечание юриста.
  const hideNotes = scopedObjectIds.length > 0
  // task 333: гейт редактирования раздела «contracts»
  const canEditContracts = canEdit('contracts')

  const [activeTab, setActiveTab] = useState('info')
  const [contract, setContract] = useState(null)
  const [attachments, setAttachments] = useState([])
  const [auditLog, setAuditLog] = useState([])
  const [advances, setAdvances] = useState([])
  const [loading, setLoading] = useState(true)
  // Сверка с Signal (интеграция 23.11.2026): включена на сервере и у человека есть доступ — строка «Путь к Signal» с состоянием,
  // списком файлов папки и действиями; иначе (и при сбое сервера) — прежняя ссылка SignalLinkCell. signalStatus — ответ
  // /api/signal/status (null — ещё не пришёл или сервер сверки недоступен).
  const [signalStatus, setSignalStatus] = useState(null)
  // Сообщение после смены ссылки Signal в окне путей (Р8): «Найдена папка…» или противоречие — с «Сверить» и «Позже».
  const [signalNotice, setSignalNotice] = useState(null)
  const [signalDialog, setSignalDialog] = useState(null) // { opener } — окно сверки по сообщению
  const [signalRev, setSignalRev] = useState(0) // растёт — строка «Путь к Signal» перечитывает данные сервера
  const signalSeq = useRef(0)
  const signalNoticeRef = useRef(null)
  // Вид снят (ушли на другой документ): ответы запросов этого документа ничего не меняют, и сообщение им не показывается.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  // Окно правки трёх путей: { anchor — кнопка строки, focus — поле, куда ставится фокус }.
  const [pathsEditor, setPathsEditor] = useState(null)
  // В окне путей набран текст, которого ещё нет в договоре: вкладку не переключают молча.
  const [pathsDirty, setPathsDirty] = useState(false)
  const [pathsBusy, setPathsBusy] = useState(false) // окно путей пишет
  // Понятийные соглашения договора (s3_documents, doc_category = 'concept_agreement').
  const [conceptDocs, setConceptDocs] = useState([])
  // Всё дерево документа: сам договор и его ДС. Нужно и для сумм, и для навигации.
  const [family, setFamily] = useState([])
  // Дерево прочитано (или недоступно): до этого ID ДС не показываем — мелькнул бы прежний сквозной.
  const [familyReady, setFamilyReady] = useState(false)
  // Юрист — учётка действующего юриста ОСП (utils/contractLawyer.js, 20270226): ФИО — из list_osp_lawyers.
  const [employees, setEmployees] = useState(() => new Map())
  useEffect(() => {
    let alive = true
    fetchOspLawyers()
      .then(list => { if (alive) setEmployees(employeesById(list)) })
      .catch(err => console.error('Ошибка загрузки юристов ОСП:', err.message))
    return () => { alive = false }
  }, [])

  // Авансирование
  const [advForm, setAdvForm] = useState({ planned_date: '', amount: '', description: '', paid_date: '' })
  const [editingAdvId, setEditingAdvId] = useState(null)

  // Универсальная запись в аудит-лог: строка — services/contractFields (та же, что пишет реестр договоров).
  const logEvent = useCallback(
    (eventType, payload = {}) => logContractEvent(contractId, eventType, payload, userProfile?.full_name),
    [contractId, userProfile],
  )

  // «История» договора: читается отдельно — после каждой записи из вкладок карточки. Запись трёх путей одним окном читает её
  // трижды подряд: у запросов — номера, применяется ответ последнего начатого (запоздавший, прочитанный раньше, свежую
  // «Историю» не затирает).
  const auditSeq = useRef(0)
  const fetchAuditLog = useCallback(async () => {
    const mine = ++auditSeq.current
    try {
      const { data: logRows } = await db
        .from('contract_audit_log')
        .select('*')
        .eq('contract_id', contractId)
        .order('changed_at', { ascending: false })
      if (mine === auditSeq.current) setAuditLog(logRows || [])
    } catch (err) {
      console.warn('Не удалось обновить историю договора:', err.message)
    }
  }, [contractId])

  const fetchContract = useCallback(async () => {
    try {
      const { data, error } = await db
        .from('contracts')
        .select('*, objects(name), counterparties(id, name, inn, kpp, legal_address, actual_address, website, work_type), contract_counterparties(sort_order, counterparties(id, name, inn, kpp, legal_address, actual_address, website, work_type)), tenders(work_description, public_tender_number)')
        .eq('id', contractId)
        .single()
      if (error) throw error
      setContract(data)

      const { data: caRows } = await db
        .from('contract_attachments')
        .select('object_contract_attachments(id, name, link, sort_order)')
        .eq('contract_id', contractId)
      const list = (caRows || [])
        .map(r => r.object_contract_attachments)
        .filter(Boolean)
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      setAttachments(list)

      await fetchAuditLog()
    } catch (err) {
      console.error('Ошибка загрузки договора:', err.message)
    }
  }, [contractId, fetchAuditLog])

  // Дерево документа грузим одним запросом по корню: и договор, и все его ДС.
  // Пока миграция с root_contract_id не применена, запрос падает — тогда просто
  // не показываем блок ДС, остальная карточка работает как раньше.
  const rootId = contract?.root_contract_id || contract?.id || null
  const fetchFamily = useCallback(async () => {
    if (!rootId) return
    try {
      const { data, error } = await db
        .from('contracts')
        .select('id, display_id, record_type, parent_contract_id, root_contract_id, status, deleted_at, contract_number, contract_date, contract_amount, psdc_total, gp_amount, currency, vat_rate, amount_includes_vat, bsm, work_name, work_start_date, work_end_date, warranty_retention_percent, warranty_retention_period, warranty_period, gen_director_name, phone, email, comments, changed_fields, tender_id, tenders(work_description, public_tender_number)')
        .or(`id.eq.${rootId},root_contract_id.eq.${rootId}`)
        .is('deleted_at', null)
      if (error) throw error
      setFamily(data || [])
    } catch (err) {
      console.warn('Дерево документа недоступно:', err.message)
      setFamily([])
    } finally {
      setFamilyReady(true)
    }
  }, [rootId])

  useEffect(() => { fetchFamily() }, [fetchFamily])

  useEffect(() => {
    let alive = true
    signal.status().then((st) => { if (alive) setSignalStatus(st) })
    return () => { alive = false }
  }, [])
  const signalOn = signalStatus?.enabled === true && (signalStatus.canView === true || signalStatus.canEdit === true)
  // Сверка после смены ссылки — только у того, кто может править Signal и «Договоры» (как в реестре: signalCanEdit).
  const signalCanEdit = signalStatus?.enabled === true && signalStatus.canEdit === true && canEditContracts

  // Ссылку на папку Signal меняет решение человека в строке «Путь к Signal»: перечитываем только её, остальная карточка
  // (вкладки с несохранённым вводом и т.п.) не трогается.
  const refreshSignalLink = useCallback(async () => {
    try {
      const { data } = await db.from('contracts').select('signal_link').eq('id', contractId).single()
      if (data) setContract((prev) => (prev && prev.id === contractId ? { ...prev, signal_link: data.signal_link ?? null } : prev))
    } catch { /* ссылка в карточке обновится при следующей загрузке */ }
  }, [contractId])

  // Файлы понятийного соглашения договора — только этого документа (после загрузки и удаления перечитываются они одни).
  const fetchConceptDocs = useCallback(async () => {
    try {
      const { data, error } = await db
        .from('s3_documents')
        .select(CONCEPT_DOC_COLUMNS)
        .eq('owner_type', 'contract')
        .eq('doc_category', 'concept_agreement')
        .eq('owner_id', contractId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
      if (error) throw error
      setConceptDocs(data || [])
    } catch (err) {
      console.warn('Не удалось загрузить понятийные соглашения:', err.message)
      setConceptDocs([])
    }
  }, [contractId])
  useEffect(() => { fetchConceptDocs() }, [fetchConceptDocs])

  // Запись из вкладок карточки прошла: поля показанного документа (шапка, строки «Информации») меняются сразу, без перезагрузки.
  // id — документ, в который писали: запись в другой документ показанную карточку не меняет.
  const patchContract = useCallback((id, patch) => {
    setContract((prev) => (prev && prev.id === id ? { ...prev, ...patch } : prev))
  }, [])
  // …и вместе с «Историей»: журнал и дерево ДС (статусы) перечитываются.
  const afterWrite = useCallback(async () => {
    await Promise.all([fetchAuditLog(), fetchFamily()])
  }, [fetchAuditLog, fetchFamily])

  // Сверка после смены ссылки на Signal (Р8): по снимку, без SIGNAL; ждём не дольше 3 с, сохранение не задерживаем (вызов не
  // ждут). Нашлась папка или противоречие — сообщение с «Сверить» / «Позже»; ничего — без сообщения. Строка «Путь к Signal»
  // перечитывается в любом случае: сервер мог пересчитать состояние по новой ссылке. Ответ, пришедший после ухода на другой
  // документ (вид снят) или после более нового решения (signalSeq), сообщения не ставит.
  const checkSignalAfterSave = useCallback(async (headline) => {
    if (!signalCanEdit) return
    const mine = ++signalSeq.current
    const res = await signal.match([contractId], { timeoutMs: 3000 })
    if (!mounted.current || mine !== signalSeq.current) return
    const item = res.items.find((i) => i.id === contractId)
    const notice = item ? matchNotice(item) : null
    setSignalNotice(notice ? { headline, ...notice } : null)
    setSignalRev((v) => v + 1)
  }, [signalCanEdit, contractId])
  // Сообщение появилось сверху страницы, а человек мог менять путь внизу — страница прокручивается к нему; фокус не забираем.
  useEffect(() => {
    if (signalNotice) signalNoticeRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [signalNotice])
  // Решение человека в окне сверки сохранено сервером (окно по сообщению и окно из строки «Путь к Signal» — одно и то же):
  // ссылка договора (если сменилась) обновляется сразу; прежнее сообщение о сверке снято (решение его закрыло), а если папка
  // подтверждена с мягким замечанием (корпус, очередь или секция не совпали; папка допсоглашения) — на его месте сообщение
  // «Папка в Signal подтверждена» с этим замечанием, как в реестре (handleSignalChanged).
  const applySignalDecision = useCallback((r) => {
    if (!mounted.current || !r?.contractId || r.contractId !== contractId) return
    signalSeq.current++ // запоздавший ответ сверки прежнюю ссылку уже не покажет
    if ('signalLink' in r) patchContract(contractId, { signal_link: r.signalLink || null })
    const warned = softWarningText(r.warning)
    setSignalNotice(warned ? { headline: 'Папка в Signal подтверждена', text: warned, kind: 'warn', info: true } : null)
    fetchAuditLog()
  }, [contractId, patchContract, fetchAuditLog])
  // Окно по сообщению: строка «Путь к Signal» об этом решении ещё не знает — перечитывается.
  const handleSignalDecided = useCallback((r) => {
    applySignalDecision(r)
    setSignalRev((v) => v + 1)
  }, [applySignalDecision])
  // Строка «Путь к Signal» сама перечитала данные после решения (подтвердили, заменили, отвязали) или «Обновить»: перечитываем
  // ссылку договора и показываем то же сообщение; простое «Обновить» сообщений не касается.
  const handleSignalRowChanged = useCallback((info) => {
    refreshSignalLink()
    if (info?.action !== 'refresh') applySignalDecision(info)
  }, [refreshSignalLink, applySignalDecision])

  const docIndex = useMemo(() => buildDocIndex(family), [family])
  const rootDoc = rootId ? docIndex.byId.get(rootId) : null
  const parentDoc = contract?.parent_contract_id ? docIndex.byId.get(contract.parent_contract_id) : null
  // Тендер документа; у ДС без своего — тендер договора.
  const tender = contract ? docTender(contract, docIndex.byId) : null
  // ID для показа: у договора — свой, у ДС — ID договора и № ДС (131.1).
  const idOf = (doc) => docIdLabel(doc, docIndex)
  // Плоское дерево от корня: договор → его ДС → их изменения.
  const familyTree = useMemo(
    () => (rootDoc ? flattenTree(rootDoc, docIndex) : []),
    [rootDoc, docIndex])
  const actualAmount = rootDoc ? contractActualAmount(rootDoc, docIndex) : null
  // Действующая редакция условий: договор с учётом завершённых ДС на изменение
  // ВОР. Закреплённые поля (№, ID, объект, дата, контрагент) ДС не трогают.
  const selfDoc = contract ? docIndex.byId.get(contract.id) : null
  const terms = useMemo(
    () => (selfDoc ? currentTerms(selfDoc, docIndex) : { view: null, sources: {}, applied: [] }),
    [selfDoc, docIndex])
  const branchCurrentAmount = selfDoc && terms.applied.length > 0 ? branchAmount(selfDoc, docIndex) : null

  const fetchAdvances = useCallback(async () => {
    const { data } = await db
      .from('contract_advance_schedule')
      .select('*')
      .eq('contract_id', contractId)
      .order('sort_order', { ascending: true })
    setAdvances(data || [])
  }, [contractId])

  useEffect(() => {
    setLoading(true)
    Promise.all([fetchContract(), fetchAdvances()]).finally(() => setLoading(false))
  }, [fetchContract, fetchAdvances])

  const formatDate = (dateStr) => {
    if (!dateStr) return '—'
    return new Date(dateStr).toLocaleDateString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' })
  }

  const formatDateTime = (ts) => {
    if (!ts) return ''
    const d = new Date(ts)
    return d.toLocaleDateString('ru-RU') + ', ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  }

  // Условия для показа: поля записи, поверх — изменённые завершёнными ДС.
  const shown = contract
    ? { ...contract, ...Object.fromEntries(Object.keys(terms.sources).map(f => [f, terms.view[f]])) }
    : null
  // Пометка «изменено ДС ID …» рядом со значением.
  const withSource = (field, value) => {
    const src = terms.sources[field]
    if (!src) return value
    return (
      <>
        {value || '—'}
        <Link to={`/contracts/${src.id}`} state={cardLinkState} className="cd-term-src" title={`Условие изменено дополнительным соглашением ID ${idOf(src)}`}>
          изм. ДС ID {idOf(src)}
        </Link>
      </>
    )
  }

  const currency = shown?.currency || 'RUB'
  const money = (amount) => formatMoney(amount, currency) || '—'

  // --- Авансирование ---
  const handleSaveAdvance = async (e) => {
    e.preventDefault()
    const payload = {
      contract_id: contractId,
      planned_date: advForm.planned_date || null,
      amount: advForm.amount === '' ? null : advForm.amount,
      description: advForm.description || null,
      paid_date: advForm.paid_date || null,
    }
    try {
      if (editingAdvId) {
        const { error } = await db.from('contract_advance_schedule').update(payload).eq('id', editingAdvId)
        if (error) throw error
      } else {
        payload.sort_order = advances.length
        const { error } = await db.from('contract_advance_schedule').insert([payload])
        if (error) throw error
      }
      await logEvent('advance_updated', { description: editingAdvId ? 'Изменён транш авансирования' : 'Добавлен транш авансирования' })
      setAdvForm({ planned_date: '', amount: '', description: '', paid_date: '' })
      setEditingAdvId(null)
      fetchAdvances()
    } catch (err) {
      alert('Ошибка: ' + err.message)
    }
  }

  const handleEditAdvance = (a) => {
    setEditingAdvId(a.id)
    setAdvForm({
      planned_date: a.planned_date || '',
      amount: a.amount ?? '',
      description: a.description || '',
      paid_date: a.paid_date || '',
    })
  }

  const handleDeleteAdvance = async (id) => {
    if (!window.confirm('Удалить транш?')) return
    try {
      const { error } = await db.from('contract_advance_schedule').delete().eq('id', id)
      if (error) throw error
      await logEvent('advance_updated', { description: 'Удалён транш авансирования' })
      if (editingAdvId === id) { setEditingAdvId(null); setAdvForm({ planned_date: '', amount: '', description: '', paid_date: '' }) }
      fetchAdvances()
    } catch (err) {
      alert('Ошибка: ' + err.message)
    }
  }

  const advancesTotal = advances.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0)

  // Правка пути в окне трёх путей: запись и «История» — services/contractFields (как у реестра). Сообщение об отказе показывает
  // само окно (оно остаётся открытым). Новую ссылку на Signal сервер сверяет сразу: сохранение не ждёт.
  const savePath = async (field, value) => {
    const res = await saveContractField({
      contractId,
      field,
      value,
      contract,
      employees,
      actorName: userProfile?.full_name,
      onSaved: (saved) => patchContract(contractId, { [field]: saved }),
    })
    if (!res.ok) return { ok: false, message: res.message }
    if (res.changed) {
      fetchAuditLog()
      if (field === 'signal_link') checkSignalAfterSave('Ссылка на Signal сохранена')
    }
    return { ok: true }
  }

  if (loading) {
    return <div className="contract-registry"><div className="loading" style={{ padding: '3rem', textAlign: 'center' }}>Загрузка...</div></div>
  }
  // Скоуп по объекту: руководитель не видит договор чужого объекта даже по прямой ссылке.
  if (contract && scopedObjectIds.length > 0 && !scopedObjectIds.includes(contract.object_id)) {
    return (
      <AccessDenied
        title="Договор недоступен"
        message="Этот договор относится к другому объекту, вне вашего доступа. Обратитесь к администратору, если нужен доступ."
        backTo={CONTRACTS_REGISTRY_PATH}
      />
    )
  }
  if (!contract) {
    return <div className="contract-registry"><div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-tertiary)' }}>Договор не найден</div></div>
  }

  // Стороны договора (может быть несколько). Старые договоры — только основной контрагент.
  const partyRows = contract.contract_counterparties || []
  const parties = partyRows.length > 0
    ? [...partyRows].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map(r => r.counterparties).filter(Boolean)
    : (contract.counterparties ? [contract.counterparties] : [])
  const statusLabel = STATUS_LABEL[contract.status] || contract.status
  const lawyerName = contractLawyerName(contract, employees)
  const isDeleted = !!contract.deleted_at
  const vatLabel = shown.vat_rate != null
    ? `${shown.vat_rate}% (${shown.amount_includes_vat ? 'с НДС' : 'без НДС'})`
    : null
  // Сумма документа: применённая ПСДЦ, иначе ручная (одно правило с реестром).
  const documentAmount = effectiveDocumentAmount(contract)
  const psdcApplied = hasAppliedPsdc(contract)
  // Генподряд: сумма ДГП и наценка относительно суммы подряда (в реестре они были второй и третьей строкой суммы).
  const dgpText = formatMoney(contract.gp_amount, currency)
  const markupText = formatPercent(gpMarkup(contract))
  // Пути и понятийное соглашение правят при праве правки «Договоров»; у удалённого документа — только показ.
  const canEditPaths = canEditContracts && !isDeleted
  const openPaths = (anchor, focus) => setPathsEditor({ anchor, focus })
  // Вкладка меняется — окно путей закрывается (оно живёт на «Информации»). Пока оно пишет — вкладка не переключается; набранное,
  // но не сохранённое молча не теряется: человека спрашивают.
  const switchTab = (key) => {
    if (key === activeTab) return
    if (pathsEditor) {
      if (pathsBusy) return
      if (pathsDirty && !window.confirm('В окне путей есть несохранённые изменения. Перейти на другую вкладку и закрыть окно без сохранения?')) return
    }
    setPathsEditor(null)
    setActiveTab(key)
  }

  return (
    <div className="contract-registry contract-detail">
      <div className="registry-header cd-header">
        {/* «←»: пришли из реестра (его ссылка несёт state.fromRegistry, ссылки внутри карточек — дальше, с глубиной) — на столько записей
            истории назад, сколько карточек открыто с реестра, тот же вид, что и «Назад» браузера; иначе (прямая ссылка) — открыть
            реестр новой записью: он чистый. */}
        <button
          className="cd-back"
          onClick={() => (registryDepth ? navigate(-registryDepth) : navigate(CONTRACTS_REGISTRY_PATH))}
          aria-label="Назад к списку"
        >←</button>
        <div className="cd-header-info">
          <div className="cd-title-row">
            <h2>
              {contract.contract_number
                ? `Договор № ${contract.contract_number}`
                : <>Договор <span className="cds-missing">(№ не присвоен)</span></>}
            </h2>
            <span className={`cd-status ${STATUS_CLASS[contract.status] || ''}`}>{statusLabel}</span>
            {isDeleted && <span className="cd-status cd-status-deleted">Удалён</span>}
          </div>
          <div className="cd-chips">
            <span className="cd-chip">
              {contract.contract_date ? `от ${formatDate(contract.contract_date)}` : <span className="cds-missing">дата не указана</span>}
            </span>
            {contract.display_id != null && (familyReady || !isAmendment(contract)) && (
              <span className="cd-chip cd-chip-id" title={isAmendment(contract) ? `ID договора и № ДС; сквозной ID — ${contract.display_id}` : 'Постоянный ID документа в портале'}>
                <span className="cd-chip-l">ID</span> {idOf(contract)}
              </span>
            )}
            {contract.objects?.name && <span className="cd-chip"><span className="cd-chip-l">Объект</span> {contract.objects.name}</span>}
            {parties[0]?.name && <span className="cd-chip"><span className="cd-chip-l">Контрагент</span> {parties[0].name}</span>}
            {branchCurrentAmount != null
              ? <span className="cd-chip" title="С учётом завершённых ДС на изменение ВОР"><span className="cd-chip-l">Действующая сумма</span> {money(branchCurrentAmount)}</span>
              : money(documentAmount) !== '—' && <span className="cd-chip"><span className="cd-chip-l">{psdcApplied ? 'Сумма по ПСДЦ' : 'Сумма'}</span> {money(documentAmount)}</span>}
            {lawyerName && <span className="cd-chip"><span className="cd-chip-l">Юрист</span> {lawyerName}</span>}
            {contract.signed_date && <span className="cd-chip"><span className="cd-chip-l">План. подписания</span> {formatDate(contract.signed_date)}</span>}
          </div>
        </div>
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
                <button type="button" className="srd-btn is-primary" onClick={(e) => setSignalDialog({ opener: e.currentTarget })}>Сверить</button>
                <button type="button" className="srd-btn" onClick={() => setSignalNotice(null)}>Позже</button>
              </>
            )}
          </div>
        </div>
      )}

      <div className="contract-tabs">
        {TABS.map(t => (
          <button
            key={t.key}
            className={`contract-tab${activeTab === t.key ? ' active' : ''}`}
            onClick={() => switchTab(t.key)}
          >
            {t.label}
            {t.key === 'advances' && advances.length > 0 && <span className="contract-tab-badge">{advances.length}</span>}
            {t.key === 'history' && auditLog.length > 0 && <span className="contract-tab-badge">{auditLog.length}</span>}
          </button>
        ))}
      </div>

      {/* ВКЛАДКА: Информация */}
      {activeTab === 'info' && (
        <div className="contract-detail-grid">
          <div className="contract-section">
            <h3>Основная информация</h3>
            <div className="info-rows">
              <InfoRow label="ID портала" value={familyReady || !isAmendment(contract) ? idOf(contract) : null} mono />
              <InfoRow label="Тип" value={DOC_TYPE_LABEL[contract.record_type] || 'Договор'} />
              {/* Вид договора (миграция 20270431): у ДС своего нет; колонки нет — строки нет. */}
              {!isAmendment(contract) && 'contract_kind' in contract && <InfoRow label="Вид договора" value={kindLabel(contract.contract_kind)} />}
              {isAmendment(contract) && rootDoc && rootDoc.id !== contract.id && (
                <InfoRow
                  label="Основной договор"
                  value={<Link to={`/contracts/${rootDoc.id}`} state={cardLinkState} style={{ color: 'var(--primary-color)' }}>
                    ID {rootDoc.display_id}{rootDoc.contract_number ? ` · № ${rootDoc.contract_number}` : ''}
                  </Link>}
                />
              )}
              {isAmendment(contract) && parentDoc && (
                <InfoRow
                  label="Изменяемый документ"
                  value={<Link to={`/contracts/${parentDoc.id}`} state={cardLinkState} style={{ color: 'var(--primary-color)' }}>
                    ID {idOf(parentDoc)} · {DOC_TYPE_SHORT[parentDoc.record_type] || 'Договор'}
                  </Link>}
                />
              )}
              {isAmendment(contract) && (contract.changed_fields || []).length > 0 && (
                <InfoRow
                  label="Изменяет условия"
                  value={contract.changed_fields.map(f => OVERRIDABLE_FIELD_LABEL[f] || f).join(', ')}
                />
              )}
              {terms.applied.length > 0 && (
                <InfoRow
                  label="Действующая редакция"
                  value={<span className="cd-terms-applied">
                    с учётом ДС{' '}
                    {terms.applied.map((d, i) => (
                      <span key={d.id}>
                        {i > 0 && ', '}
                        <Link to={`/contracts/${d.id}`} state={cardLinkState} style={{ color: 'var(--primary-color)' }}>ID {idOf(d)}</Link>
                      </span>
                    ))}
                  </span>}
                />
              )}
              <InfoRow label={isAmendment(contract) ? '№ ДС' : '№ договора'} value={contract.contract_number} />
              <InfoRow label="Дата" value={formatDate(contract.contract_date)} />
              <InfoRow label="Объект" value={contract.objects?.name} />
              <InfoRow
                label="Тендер"
                value={tender
                  ? <Link to={`/tenders/${tender.id}`} title={tender.description}>{tenderTitle(tender)}{tender.inherited ? ' (договора)' : ''}</Link>
                  : 'не привязан'}
              />
              <InfoRow label={isAmendment(contract) ? 'Предмет ДС' : 'Описание работ'} value={withSource('work_name', shown.work_name || contract.tenders?.work_description)} />
              <InfoRow
                label={familyTree.length > 0 && !isAmendment(contract) ? 'Исходная сумма' : 'Сумма'}
                value={psdcApplied ? `${money(documentAmount)} (по ПСДЦ)` : money(documentAmount)}
              />
              {psdcApplied && (
                <InfoRow label="Ручная сумма" value={contract.contract_amount != null ? `${money(contract.contract_amount)} — действует, если удалить ПСДЦ` : 'не задана'} />
              )}
              {branchCurrentAmount != null && Number(branchCurrentAmount) !== Number(documentAmount || 0) && (
                <InfoRow label="Действующая сумма" value={`${money(branchCurrentAmount)} — с учётом изменений ВОР`} />
              )}
              {/* Актуальную показываем, только когда завершённые ДС её изменили. */}
              {!isAmendment(contract) && actualAmount != null && Number(actualAmount) !== Number(documentAmount || 0) && (
                <InfoRow label="Актуальная сумма" value={money(actualAmount)} />
              )}
              {/* Генподряд (раньше — вторая строка суммы в реестре): сумма ДГП и наценка относительно суммы подряда. */}
              {dgpText && (
                <InfoRow label="Сумма ДГП" title="Договор генподряда — сумма по тем же работам от заказчика" value={dgpText} />
              )}
              {markupText && (
                <InfoRow label="% ГП" title="Генподрядный коэффициент: сумма ДГП / сумма ДП" value={markupText} />
              )}
              <InfoRow label="Валюта" value={withSource('currency', shown.currency || 'RUB')} />
              <InfoRow label="Ставка НДС" value={terms.sources.vat_rate || terms.sources.amount_includes_vat
                ? withSource(terms.sources.vat_rate ? 'vat_rate' : 'amount_includes_vat', vatLabel)
                : vatLabel} />
              <InfoRow label="Статус" value={statusLabel} />
              <InfoRow label="Ответственный юрист" value={lawyerName} />
              {/* Три пути документа и понятийное соглашение (с 18.12.2026 их вносят и меняют здесь, а не в реестре): у каждой строки
                  пути — кнопка, она открывает одно окно на все три пути (DocPathsPopover) и ставит фокус в свою строку; пустая строка —
                  «Указать». Запись и «История» — services/contractFields. Без права правки «Договоров» (и у удалённого документа) —
                  только показ. */}
              <InfoRow
                label="Путь к папке"
                value={contract.folder_path ? <FolderPathCell value={contract.folder_path} /> : null}
                action={<PathEditButton canEdit={canEditPaths} filled={!!contract.folder_path} field="folder_path" name="путь к папке" onEdit={openPaths} />}
              />
              <InfoRow
                label="Путь к Signal"
                value={signalOn
                  ? (
                    <SignalPathRow
                      contractId={contract.id}
                      contract={contract}
                      canEdit={canEditContracts && !isDeleted}
                      fallback={contract.signal_link ? <SignalLinkCell value={contract.signal_link} /> : null}
                      onLinkChanged={handleSignalRowChanged}
                      refreshKey={signalRev}
                    />
                  )
                  : (contract.signal_link ? <SignalLinkCell value={contract.signal_link} /> : null)}
                action={<PathEditButton canEdit={canEditPaths} filled={!!contract.signal_link} field="signal_link" name="путь к Signal" onEdit={openPaths} />}
              />
              <InfoRow
                label={LARIX_LINK_LABEL}
                value={larixLink(contract) ? <LarixLinkCell value={larixLink(contract)} /> : null}
                action={<PathEditButton canEdit={canEditPaths} filled={!!larixLink(contract)} field={LARIX_LINK_FIELD} name={`путь к ${LARIX_NAME}`} onEdit={openPaths} />}
              />
              <InfoRow label={`Внесён в ${LARIX_NAME}`} value={isInLarix(contract) ? 'Да' : 'Нет'} />
              <InfoRow
                label="Понятийное соглашение"
                value={conceptDocs.length > 0 || canEditPaths
                  ? <ConceptAgreementCell files={conceptDocs} contractId={contract.id} canEdit={canEditPaths} onChanged={fetchConceptDocs} />
                  : null}
              />
            </div>
          </div>

          {/* Дерево документа: договор и все его соглашения. Каждая строка —
              ссылка на карточку, отступ показывает, что чем изменяется. */}
          <div className="contract-section contract-section-wide">
            <div className="cd-ds-head">
              <h3>Дополнительные соглашения{familyTree.length > 0 ? ` (${familyTree.length})` : ''}</h3>
              {canEditContracts && !isDeleted && (
                <div className="cd-ds-actions">
                  {[DOC_TYPE.CHANGE, DOC_TYPE.EXTRA].map(type => {
                    const plan = planAmendment(type, contract, docIndex)
                    return (
                      <button
                        key={type}
                        type="button"
                        className="btn-secondary"
                        disabled={!plan.ok}
                        title={plan.ok ? DOC_TYPE_LABEL[type] : labelDocIds(plan.reason, docIndex)}
                        onClick={() => navigate(`${CONTRACTS_REGISTRY_PATH}?ds=${contract.display_id}&ds_type=${type}`)}
                      >+ {DOC_TYPE_LABEL[type]}</button>
                    )
                  })}
                </div>
              )}
            </div>
            {familyTree.length === 0 ? (
              <p className="cd-ds-empty">Соглашений нет. Условия договора действуют в исходной редакции.</p>
            ) : (
              <div className="cd-ds-list">
                {familyTree.map(({ doc, depth }) => (
                  <Link
                    key={doc.id}
                    to={`/contracts/${doc.id}`}
                    state={cardLinkState}
                    className={`cd-ds-item${doc.id === contract.id ? ' is-current' : ''}`}
                    style={{ marginLeft: `${depth * 1.25}rem` }}
                  >
                    <span className="cd-ds-id">ID {idOf(doc)}</span>
                    <span className={`ds-type-badge is-${doc.record_type}`}>{DOC_TYPE_SHORT[doc.record_type]}</span>
                    <span className="cd-ds-num">{doc.contract_number ? `№ ${doc.contract_number}` : 'без номера'}</span>
                    <span className="cd-ds-date">{doc.contract_date ? formatDate(doc.contract_date) : '—'}</span>
                    <span className="cd-ds-amount">{money(effectiveDocumentAmount(doc))}</span>
                    <span className={`cd-status ${STATUS_CLASS[doc.status] || ''}`}>{STATUS_LABEL[doc.status] || doc.status}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className="contract-section">
            <h3>{parties.length > 1 ? 'Реквизиты сторон договора' : 'Реквизиты контрагента'}</h3>
            {parties.length === 0 ? (
              <div className="info-rows"><InfoRow label="Наименование" value={null} /></div>
            ) : parties.map((cp, i) => (
              <div key={cp.id || i} className="info-rows" style={i > 0 ? { marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border-color)' } : undefined}>
                {parties.length > 1 && (
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: '0.25rem' }}>
                    {i === 0 ? 'Основной контрагент' : `Сторона ${i + 1}`}
                  </div>
                )}
                <InfoRow label="Наименование" value={cp.name} />
                <InfoRow label="ИНН" value={cp.inn} mono />
                <InfoRow label="КПП" value={cp.kpp} mono />
                <InfoRow label="Юр. адрес" value={cp.legal_address} />
                <InfoRow label="Факт. адрес" value={cp.actual_address} />
                {cp.website && (
                  <InfoRow label="Сайт" value={<a href={cp.website} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary-color)' }}>{cp.website}</a>} />
                )}
              </div>
            ))}
          </div>

          <div className="contract-section">
            <h3>Сроки работ</h3>
            <div className="info-rows">
              <InfoRow label="Начало работ" value={withSource('work_start_date', formatDate(shown.work_start_date))} />
              <InfoRow label="Окончание работ" value={withSource('work_end_date', formatDate(shown.work_end_date))} />
            </div>
          </div>

          <div className="contract-section">
            <h3>Гарантийные условия</h3>
            <div className="info-rows">
              <InfoRow label="Срок гарантии" value={withSource('warranty_period', shown.warranty_period)} />
              <InfoRow label="Гарантийное удержание" value={withSource('warranty_retention_percent', shown.warranty_retention_percent ? `${shown.warranty_retention_percent}%` : null)} />
              <InfoRow label="Срок удержания" value={withSource('warranty_retention_period', shown.warranty_retention_period)} />
            </div>
          </div>

          {(shown.gen_director_name || shown.phone || shown.email || shown.bsm || shown.comments) && (
            <div className="contract-section">
              <h3>Дополнительно</h3>
              <div className="info-rows">
                {shown.gen_director_name && <InfoRow label="ФИО ген.директора" value={withSource('gen_director_name', shown.gen_director_name)} />}
                {shown.phone && <InfoRow label="Телефон" value={withSource('phone', shown.phone)} />}
                {shown.email && <InfoRow label="Email" value={withSource('email', shown.email)} />}
                {shown.bsm && <InfoRow label="БСМ" value={withSource('bsm', shown.bsm)} />}
                {shown.comments && <InfoRow label="Комментарии" value={withSource('comments', shown.comments)} />}
              </div>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="contract-section contract-section-wide">
              <h3>Приложения ({attachments.length})</h3>
              <ul className="attachments-readonly">
                {attachments.map(a => (
                  <li key={a.id}>
                    {a.link
                      ? <a href={a.link} target="_blank" rel="noopener noreferrer">{a.name}</a>
                      : <span>{a.name}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

        </div>
      )}

      {/* ВКЛАДКА: Работа юриста (статус, юрист, даты, примечание юриста, приложения) — и у договора, и у ДС */}
      {activeTab === 'lawyer' && (
        <div className="contract-detail-grid cl-tab">
          <ContractLawyerTab
            key={contract.id}
            contract={contract}
            employees={employees}
            canEdit={canEditContracts && !isDeleted}
            hideNotes={hideNotes}
            actorName={userProfile?.full_name}
            labelIds={(text) => labelDocIds(text, docIndex)}
            onPatch={patchContract}
            onWritten={afterWrite}
          />
        </div>
      )}

      {/* ВКЛАДКА: ПСДЦ / ВОР */}
      {activeTab === 'psdc' && (
        <PsdcPanel
          documentId={contractId}
          displayId={contract.display_id}
          idLabel={idOf(contract)}
          labelIds={(text) => labelDocIds(text, docIndex)}
          onChanged={() => { fetchContract(); fetchFamily() }}
        />
      )}

      {/* ВКЛАДКА: Авансирование */}
      {activeTab === 'advances' && (
        <div className="advances-tab">
          <div className="psdc-header">
            <span>График авансирования</span>
            <span className="advances-summary">
              Итого по графику: <strong>{formatMoney(advancesTotal, currency)}</strong>
              {documentAmount != null && (
                <span className={advancesTotal > Number(documentAmount) ? ' adv-over' : ''}>
                  {' '}из суммы договора {money(documentAmount)}
                </span>
              )}
            </span>
          </div>

          <table className="psdc-table advances-table">
            <thead>
              <tr>
                <th>Плановая дата</th>
                <th>Сумма</th>
                <th>Комментарий</th>
                <th>Факт. дата выдачи</th>
                {canEditContracts && <th></th>}
              </tr>
            </thead>
            <tbody>
              {advances.length === 0 ? (
                <tr><td colSpan={canEditContracts ? 5 : 4} className="center muted-dash">Траншей пока нет</td></tr>
              ) : advances.map(a => (
                <tr key={a.id}>
                  <td>{a.planned_date ? formatDate(a.planned_date) : '—'}</td>
                  <td className="money">{formatMoney(a.amount, currency) || '—'}</td>
                  <td>{a.description || ''}</td>
                  <td>{a.paid_date ? formatDate(a.paid_date) : '—'}</td>
                  {canEditContracts && (
                    <td className="center">
                      <button className="psdc-del" onClick={() => handleEditAdvance(a)} title="Изменить">✏️</button>
                      <button className="psdc-del" onClick={() => handleDeleteAdvance(a.id)} title="Удалить">🗑️</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {canEditContracts && (
            <form className="advance-form" onSubmit={handleSaveAdvance}>
              <div className="advance-form-row">
                <div>
                  <label>Плановая дата</label>
                  <input type="date" value={advForm.planned_date} onChange={(e) => setAdvForm({ ...advForm, planned_date: e.target.value })} />
                </div>
                <div>
                  <label>Сумма</label>
                  <input type="number" step="0.01" value={advForm.amount} onChange={(e) => setAdvForm({ ...advForm, amount: e.target.value })} placeholder="0.00" />
                </div>
                <div className="advance-form-desc">
                  <label>Комментарий</label>
                  <input type="text" value={advForm.description} onChange={(e) => setAdvForm({ ...advForm, description: e.target.value })} placeholder="Например: аванс 30%" />
                </div>
                <div>
                  <label>Факт. дата</label>
                  <input type="date" value={advForm.paid_date} onChange={(e) => setAdvForm({ ...advForm, paid_date: e.target.value })} />
                </div>
              </div>
              <div className="advance-form-actions">
                <button type="submit" className="btn-primary">{editingAdvId ? 'Сохранить транш' : 'Добавить транш'}</button>
                {editingAdvId && (
                  <button type="button" className="btn-secondary" onClick={() => { setEditingAdvId(null); setAdvForm({ planned_date: '', amount: '', description: '', paid_date: '' }) }}>Отмена</button>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {/* ВКЛАДКА: Документы (S3) */}
      {activeTab === 'clauses' && (
        <ContractClausesTab contractId={contractId} parties={parties} contract={contract} lawyerName={lawyerName} canEdit={canEditContracts && !isDeleted} />
      )}

      {activeTab === 'documents' && (
        <div className="contract-documents-tab">
          <S3DocumentList ownerType="contract" ownerId={contractId} title="Документы договора" excludeCategory="negotiation_template" canDelete={canEdit('contracts')} />
        </div>
      )}

      {/* ВКЛАДКА: История */}
      {activeTab === 'history' && (
        <div className="contract-section contract-section-wide">
          <h3>История изменений ({auditLog.length})</h3>
          {auditLog.length === 0 ? (
            <div className="muted-dash" style={{ padding: '0.5rem 0' }}>Истории пока нет.</div>
          ) : (
            <ul className="audit-list">
              {auditLog.map(ev => (
                <li key={ev.id} className="audit-item">
                  <div className="audit-meta">
                    <span className="audit-type">{EVENT_LABEL[ev.event_type] || ev.event_type}</span>
                    <span className="audit-date">{formatDateTime(ev.changed_at)}</span>
                  </div>
                  <div className="audit-desc">{labelDocIds(ev.description, docIndex) || '—'}</div>
                  {(ev.changed_by_name || ev.changed_by_role) && (
                    <div className="audit-who">
                      {ev.changed_by_name || 'без имени'}
                      {ev.changed_by_role ? ` (${ev.changed_by_role})` : ''}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {pathsEditor && (
        <DocPathsPopover
          doc={contract}
          anchor={pathsEditor.anchor}
          focus={pathsEditor.focus}
          label={`${isAmendment(contract) ? 'ДС' : 'договора'}${contract.contract_number ? ` № ${contract.contract_number}` : ''}`}
          onSave={savePath}
          onClose={() => setPathsEditor(null)}
          onDirtyChange={setPathsDirty}
          onBusyChange={setPathsBusy}
        />
      )}

      {signalDialog && (
        <SignalReviewDialog
          contractId={contract.id}
          contract={contract}
          returnFocus={() => (signalDialog.opener?.isConnected ? signalDialog.opener : (signalNoticeRef.current?.querySelector('button') || null))}
          onClose={() => setSignalDialog(null)}
          onChanged={handleSignalDecided}
        />
      )}
    </div>
  )
}

function InfoRow({ label, value, mono, title, action }) {
  return (
    <div className="info-row">
      <span className="info-label" title={title}>{label}</span>
      <span className={`info-value${mono ? ' mono' : ''}`}>{value || '—'}</span>
      {action}
    </div>
  )
}

// Кнопка правки пути у строки: открывает одно окно на все три пути (DocPathsPopover) и ставит фокус в поле своей строки. Та же
// кнопка и у пустой строки («Указать»), и у заполненной («Изменить»): окно встаёт у неё и не теряет опору, пока открыто.
function PathEditButton({ canEdit, filled, field, name, onEdit }) {
  if (!canEdit) return null
  return (
    <button
      type="button"
      className="cd-path-edit"
      data-path-field={field}
      title={filled ? 'Изменить пути: папка, Signal, Larix.CPM' : `Указать ${name} (в одном окне с остальными путями)`}
      aria-label={filled ? `Изменить ${name}` : `Указать ${name}`}
      onClick={(e) => onEdit(e.currentTarget, field)}
    >{filled ? 'Изменить' : 'Указать'}</button>
  )
}

export default ContractDetailPage
