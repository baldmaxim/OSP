import { Fragment, useState, useEffect, useRef, useLayoutEffect, useCallback, useMemo } from 'react'
import VirtualTableBody from '../components/VirtualTableBody'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { db } from '../api'
import { useRole } from '../contexts/RoleContext'
import { deleteDocument, moveDocument, uploadFile } from '../services/s3'
import { downloadS3File } from '../components/FileDownload'
import S3DocumentPreview from '../components/S3DocumentPreview'
import { RequestDocChip, RequestDocs } from '../components/requestDocs'
import DcRequestDocsModal from '../components/DcRequestDocsModal'
import DocCheckMdPreview from '../components/doccheck/DocCheckMdPreview'
import FilterDropdown from '../components/FilterDropdown'
import VorDivisionChip from '../components/VorDivisionChip'
import VorDivisionFilter from '../components/VorDivisionFilter'
import IconTile from '../components/IconTile'
import { IconDcRequest } from '../components/icons/NavIcons'
import { IconHardHat } from '../components/icons/TenderHubIcons'
import { IconObject, IconUser, IconSearch, IconDocsStack, IconFilter, IconClose, IconTag } from '../components/icons/ToolbarIcons'
import { IconFileSpreadsheet } from '../components/icons/BsmIcons'
import { IconPencil as IconEdit, IconTrash, IconRestore, IconClock, IconCalendar, IconLink, IconCheck as IconCheckMark } from '../components/icons/ActionIcons'
import ClampText from '../components/ClampText'
import PersonName from '../components/PersonName'
import BreakableId from '../components/BreakableId'
import PaperclipIcon from '../components/icons/PaperclipIcon'
import { useIsPhone } from '../hooks/useMediaQuery'
import useBodyClass from '../hooks/useBodyClass'
import { copyToClipboard } from '../utils/clipboard'
import { parseAmount, formatAmount } from '../utils/money'
import { AMOUNT_FIELDS, AMOUNT_LABEL, NEW_AMOUNT_FIELDS, amountExportCells, hasAmountColumns } from '../utils/dcRequestAmounts'
import DcRequestAmounts, { AMOUNT_INPUT_HINT } from '../components/DcRequestAmounts'
import {
  CHECK_STATUS_CLASS, CHECK_STATUS_LABEL, CHECK_STATUS_OPTIONS, CHECK_STATUS_SHORT, DS_TYPE_LABEL,
  DS_TYPE_OPTIONS, MATERIAL_LABEL, MATERIAL_OPTIONS, STATUS_LABEL, STATUS_OPTIONS, SUBMISSION_CLASS,
  SUBMISSION_DEFAULT, SUBMISSION_HINT, SUBMISSION_LABEL, SUBMISSION_OPTIONS, hasSubmissionColumns, hasVerdict,
  matchesRequestNo, submissionNeedsComment, submissionOf, withRequestNumbers,
  NO_SUBMISSION_RESP, contactRepresentatives, costIncreaseEmployees, hasSubmissionRespColumns, isCostIncreaseRole,
  matchPersonOption, responsibleContacts, submissionRespKey,
  STO_STATUS_CLASS, STO_STATUS_LABEL, STO_STATUS_OPTIONS, hasStoColumns, isOspEngineer, isStoRole, personKey, stoStatusOf,
  LEGACY_RESPONSIBLE_PREFIX, NO_RESPONSIBLE, cleanPersonName, dcResponsibleOf, dcResponsibleResolver, hasResponsibleUserColumns,
} from '../utils/dcRequestOptions'
import { fetchStoEmployees } from '../services/stoEmployees'
import { useResponsibleCandidates } from '../hooks/useResponsibleCandidates'
import { fetchEmployees } from '../services/employees'
import { initials } from '../utils/docCheckHelpers'
import { canHaveMd } from '../utils/fileMd'
import { CHAT_SECTION, DC_CHAT_CATEGORY, DC_CHAT_MOVED_CATEGORY, DC_FILE_PARAM, DOC_SECTIONS, dcRequestDocRows, dcRequestFileLink, isMovedToChat, splitChatFiles } from '../utils/dcRequestDocs'
import { fetchTalkFiles } from '../services/dcRequestTalk'
import { amendmentLabel, amendmentsOf, autoContractFor, contractChoicesFor, contractLabel, matchAmendment } from '../utils/dcRequestContracts'
import { VOR_DIVISIONS, VOR_DIVISION_LABEL, NO_VOR_DIVISION } from '../utils/vorDivisions'
import { fetchAllRows, fetchAllRowsParallel } from '../utils/fetchAllRows'
import { counterpartyHeads, HEAD_POSITION_FILTER } from '../utils/counterpartyHead'
import { counterpartyLabeler } from '../utils/counterpartyIdentity'
import { counterpartyFits, formerNameFor } from '../utils/counterpartyFormerNames'
import { formerText, matchCounterpartyOption } from '../utils/contractCounterpartyFilter'
import { useFormerNames } from '../hooks/useFormerNames'
import { DC_SCROLL_KEY, groupDocsByRequest, readDcView, sessionStore, writeDcView } from '../utils/dcRequestView'
import { DC_NOTE_MAX, hasNoteColumn, mergeNote } from '../utils/dcRequestNotes'
import DcRequestNote, { DcRequestNoteBlock } from '../components/DcRequestNote'
import useNoteDrafts from '../hooks/useNoteDrafts'
import useScrollMemory from '../hooks/useScrollMemory'
import useColumnWidths from '../hooks/useColumnWidths'
import ColumnResizeHandle, { ColumnWidthsReset } from '../components/ColumnResizeHandle'
import { openFolder } from '../components/FolderOpen'
import { DEADLINE_FILTERS, matchesDeadline } from '../utils/docCheckHelpers'
import {
  BOARD_SETS, DcBoard, DcBoardHeader, DcRequestWindow, KEYS, NO_PLACE, SET_KEYS, ViewSwitch, WinBox, WinRow, asDue, availableSetKeys,
  canMoveIn, canPlaceIn, columnOf, createEditTracker, hasOrderColumns, placeFor, readStored, shownPlace, useDcRequestTalk, wherePrevious, writeStored, writeWithin,
  WRITE_TIMEOUT_MS,
} from './dc-requests-board'
import { canOpenFolders, isFolderPath } from '../utils/folderOpen'
import '../components/ContractRegistry.css'
import '../components/MobileCards.css'
import './DcRequestsPage.css'
// Общий рабочий стиль разделов (docs/UI_GUIDELINES.md) — после стилей страницы.
import '../styles/fonts.css'
import '../styles/workUi.css'

// Task 306 + 307 + 309 + 310. Реестр «Заявок на ДС» — независимая сущность.
// Объект можно выбрать из ОБОИХ отделов: основное строительство и гарантийный отдел.
// Документы хранятся в s3_documents с owner_type='dc_request', notes = описание.
// Договор и номер ДС — раздельно (миграция 20261109, utils/dcRequestContracts.js): договор — из реестра
// «Договоры и ДС» (договоры контрагента заявки; единственный по объекту подставляется сам), «№ ДС» — текстом,
// «занесена в ДС» — ДС того договора (с тем же номером — подставляется само). Подразделение — коды
// подразделений ВОР, фильтр как у тендеров. Колонки «Задачи» с 27.10.2026 нет: задачи (dc_request_tasks)
// остаются в базе и в выгрузке в Excel.

const EMPTY_FORM = {
  object_id: '',
  counterparty_id: '',
  ds_number: '',
  works_description: '',
  responsible_contact_id: '',
  // Ответственный — пользователь портала (миграция 20270313); до неё — контакт «Сотрудников» выше.
  responsible_user_id: '',
  // Путь к папке с документами в хранилище (миграция 20260828).
  folder_path: '',
  // Новая заявка всегда начинается со сверки с договором. Поля выбора статуса в
  // форме нет: дальше по цепочке статус двигают чипом в таблице реестра.
  status: 'contract_check',
  expected_approval_date: '', // task 365
  amount_before: '', // task 370
  amount_after: '', // task 370
  amount_contractor: '', // миграция 20270104
  vor_amount_before: '',
  vor_amount_after: '',
  material_type: '', // task 370
  ds_type: '',
  // Миграция 20261109: договор реестра «Договоры и ДС», ДС, в которое занесена заявка, подразделение.
  contract_id: '',
  amendment_id: '',
  division: '',
}

// Этапы, исход проверки, тип ДС и тип материала — utils/dcRequestOptions.js (общие с отчётом).

// Категории файлов заявки (рабочие, отчёт по документам, итоговые) — utils/dcRequestDocs.js.

// Сколько контрагентов показывать в выпадающем поиске за раз (список большой — 1000+).
const CP_SEARCH_LIMIT = 50

// Вторая строка пункта в выборе контрагента: ИНН слева, руководитель справа — тем же серым (одноимённые «ООО Мастер»).
function CpSearchMeta({ inn, head, former }) {
  if (!inn && !head && !former) return null
  return (
    <div className="cp-search-inn cp-search-meta">
      {inn && <span>ИНН: {inn}</span>}
      {former && <span className="cp-search-head" title={`Прежнее название: ${former}`}>ранее {former}</span>}
      {head && <span className="cp-search-head" title={`${head.label}: ${head.name}`}>{head.label}: {head.name}</span>}
    </div>
  )
}

// Высота меню статуса (четыре этапа) с отступом, px: меньше места под чипом — меню открывается вверх.
const STATUS_POPOVER_SPACE = 180

// Путь заявки открывается в проводнике нажатием: путь к папке Windows и компьютер на Windows.
const folderOpenable = (path) => isFolderPath(path) && canOpenFolders()

// Столбцы таблицы (на компьютере): ширины по умолчанию в rem — по замерам содержимого (см. «Сетка реестра» в
// DcRequestsPage.css), «Описание ДС» — то, что оставалось ему в самом узком окне без прокрутки. Человек меняет
// ширины, перетаскивая границы в заголовке (hooks/useColumnWidths.js), — они запоминаются в браузере. Окно шире
// суммы — растут все столбцы пропорционально (в том числе при свёрнутом меню), уже — таблица прокручивается.
// 03.12.2026: статус заявки и ответственный — в столбце «Объект» (под названием), на месте прежнего «Статус и
// ответственный» — «Статус СТО» (миграция 20270311); «Материал» и «Тип ДС» из таблицы убраны (правятся в окне заявки),
// действия — столбиком. Набор столбцов сменился — ширины запоминаются под новым ключом (прежние свои ширины не годятся).
const DCR_WIDTHS_KEY = 'dcRequests:colWidths:v2'
const DCR_COLUMNS = [
  { key: 'num', label: '№', rem: 2.5 },                     // номер, под ним — раскрытие примечания
  { key: 'object', label: 'Объект', rem: 9.5 },             // название, дата/автор, срок, статус, ответственный
  { key: 'cp', label: 'Контрагент', rem: 10 },
  { key: 'contract', label: 'Договор и № ДС', rem: 8.5 },   // «№ СУ2-ЗИЛ33-СП-Э005-9 от 12.11.2025» в две строки
  { key: 'dsnum', label: '№ ДС', rem: 5.75 },               // без колонок договора (до миграции 20261109)
  { key: 'desc', label: 'Описание ДС', rem: 9.75 },
  { key: 'amount', label: 'Сумма', rem: 13.25 },            // «Было подано» и сумма до «999 999 999,99» в строку
  { key: 'sto', label: 'Статус СТО', rem: 10 },             // статус и ответственный СТО (миграция 20270311)
  { key: 'docs', label: 'Документы', rem: 16 },
  { key: 'sub', label: 'Статус ОКС', rem: 10 },             // «Не будет подаваться ▾» в строку
  { key: 'actions', label: 'Действия', rem: 2.25, min: 2.25 }, // кнопки 24px столбиком; своей границы нет
]

// Сколько заявок рисовать целиком; больше — только видимые строки (renderRequestRow).
const VIRTUAL_DC_FROM = 120

const TABS = [
  { key: 'all', label: 'Все заявки' },
  { key: 'contract_check', label: 'Проверка по договору' },
  { key: 'check_result', label: 'Итог проверки' },
  { key: 'in_work', label: 'В работе' },
  { key: 'completed', label: 'Завершено' },
  { key: 'deleted', label: 'Удаленные' },
]

// ── История изменений заявки (dc_request_audit_log) ─────────────────────────
const EVENT_LABEL = {
  created: 'Создание',
  status_changed: 'Смена статуса',
  field_updated: 'Изменение поля',
  soft_deleted: 'В «Удаленные»',
  restored: 'Восстановление',
  file_attached: 'Файл прикреплён',
  file_replaced: 'Файл заменён',
  file_removed: 'Файл откреплён',
  file_moved: 'Файл перенесён',
}

// Поля заявки, изменения которых пишем в историю (порядок = порядок в модалке).
// Иконки строки «путь к папке» — outline-стиль бокового меню, не эмодзи.
const pathIconProps = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
  width: 14, height: 14, 'aria-hidden': true, focusable: 'false',
}
const IconFolder = () => (
  <svg {...pathIconProps}>
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
  </svg>
)
const IconCopy = () => (
  <svg {...pathIconProps}>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
)
const IconCheck = () => (
  <svg {...pathIconProps} strokeWidth="2.4"><path d="M20 6 9 17l-5-5" /></svg>
)
const IconPencil = () => (
  <svg {...pathIconProps}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
)

const AUDIT_FIELD_LABEL = {
  object_id: 'Объект',
  counterparty_id: 'Контрагент',
  ds_number: '№ ДС',
  works_description: 'Описание ДС',
  responsible_contact_id: 'Ответственный',
  // С миграции 20270313 — пользователь портала; в журнал пишется ФИО (было → стало), как у ответственного СТО.
  responsible_user_id: 'Ответственный',
  folder_path: 'Путь к папке',
  status: 'Статус',
  expected_approval_date: 'Срок согласования',
  // Суммы — блок из двух частей (utils/dcRequestAmounts.js); amount_contractor и vor_* — миграция 20270104.
  amount_before: AMOUNT_LABEL.amount_before,
  amount_contractor: AMOUNT_LABEL.amount_contractor,
  amount_after: AMOUNT_LABEL.amount_after,
  vor_amount_before: AMOUNT_LABEL.vor_amount_before,
  vor_amount_after: AMOUNT_LABEL.vor_amount_after,
  material_type: 'Материал',
  check_status: 'Итог проверки',
  check_result_notes: 'Заключение по проверке',
  ds_type: 'Тип ДС',
  contract_id: 'Договор',
  amendment_id: 'Занесена в ДС',
  division: 'Подразделение',
  submission_check: 'Статус ОКС',
  submission_comment: 'Комментарий к статусу ОКС',
  submission_resp_user_id: 'Ответственный за статус ОКС',
  sto_status: 'Статус СТО',
  sto_user_id: 'Ответственный СТО',
  notes: 'Примечание',
}

function formatDateTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('ru-RU') + ', ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

function formatShortDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  return `${dd}.${mm}.${d.getFullYear()}`
}

// task 365 + 366: маленький popover для быстрого редактирования ориентировочного
//   срока согласования. Рендерится через React Portal в <body>, position:fixed —
//   не вызывает прокрутку родительской таблицы и не обрезается её overflow:auto.
//   Координаты считаются от anchorRect (BCR кнопки-триггера) с авто-флипом
//   вверх, если внизу не помещается.
const POPOVER_WIDTH = 248
const POPOVER_HEIGHT = 132

function DeadlinePopover({ initial, anchorRect, onClose, onSave }) {
  const [value, setValue] = useState(initial || '')
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const rootRef = useRef(null)

  useLayoutEffect(() => {
    if (!anchorRect) return
    const margin = 8
    const vw = window.innerWidth
    const vh = window.innerHeight
    let top = anchorRect.bottom + 6
    if (top + POPOVER_HEIGHT > vh - margin) {
      // не помещается снизу — переворачиваем над триггером
      top = Math.max(margin, anchorRect.top - POPOVER_HEIGHT - 6)
    }
    let left = anchorRect.left
    if (left + POPOVER_WIDTH > vw - margin) left = vw - POPOVER_WIDTH - margin
    if (left < margin) left = margin
    setPos({ top, left })
  }, [anchorRect])

  useEffect(() => {
    const handleClick = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) onClose()
    }
    const handleKey = (e) => { if (e.key === 'Escape') onClose() }
    const handleScrollOrResize = () => onClose()
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    // При прокрутке таблицы / окна позиция popover устареет — проще закрыть.
    window.addEventListener('resize', handleScrollOrResize)
    window.addEventListener('scroll', handleScrollOrResize, true)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
      window.removeEventListener('resize', handleScrollOrResize)
      window.removeEventListener('scroll', handleScrollOrResize, true)
    }
  }, [onClose])

  return createPortal(
    <div
      className="dcr-deadline-popover"
      ref={rootRef}
      style={{ top: pos.top, left: pos.left, width: POPOVER_WIDTH }}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        type="date"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoFocus
      />
      <div className="dcr-deadline-popover-actions">
        {initial && (
          <button type="button" className="dcr-deadline-btn dcr-deadline-btn-clear" onClick={() => onSave('')}>
            Очистить
          </button>
        )}
        <button type="button" className="dcr-deadline-btn dcr-deadline-btn-cancel" onClick={onClose}>
          Отмена
        </button>
        <button
          type="button"
          className="dcr-deadline-btn dcr-deadline-btn-save"
          onClick={() => onSave(value)}
          disabled={!value && !initial}
        >
          Сохранить
        </button>
      </div>
    </div>,
    document.body
  )
}

// Выбор в узкой ячейке: нативный select не переносит текст, и длинное значение
// («Доп. работы по текущему договору») обрезалось. Видимая плашка — обычный
// текст с переносом; сам select лежит поверх прозрачным слоем, поэтому клик,
// клавиатура и экранный диктор работают с настоящим select, как раньше.
function WrapSelect({ faceClassName, label, children, ...selectProps }) {
  return (
    <span className="dcr-wrap-select">
      <span className={`${faceClassName} dcr-wrap-select-face`} aria-hidden="true">
        {label}
        <svg className="dcr-wrap-select-chev" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </span>
      <select className="dcr-wrap-select-native" {...selectProps}>{children}</select>
    </span>
  )
}

// Отказ записи договора / ДС / подразделения: нет колонок — подсказка про миграцию, а не сырой текст.
function dcLinkSaveError(err, what) {
  const msg = String(err?.message || err)
  if (err?.code === 'PGRST204' || err?.code === '42703' || /contract_id|amendment_id|division/.test(msg)) {
    return `Не удалось сохранить ${what}: в базе не применена миграция 20261109_contracts_dc_requests.`
  }
  return `Ошибка сохранения (${what}): ${msg}`
}

// Договор заявки в таблице (миграция 20261109): с правом правки — выбор из договоров контрагента заявки (объект
// заявки выбран — только по нему и без объекта), без права — номер договора ссылкой на его карточку. contracts = null
// — договоры ещё грузятся.
function DcContractCell({ req, contracts, contractsById, parties, canEdit, onChange }) {
  const current = req.contract_id ? contractsById.get(req.contract_id) : null
  const currentText = req.contract_id ? (current ? contractLabel(current) : 'договор не найден') : null
  if (!canEdit || !contracts) {
    if (!req.contract_id) return <span className="muted-dash">—</span>
    return current
      ? <a className="dcr-contract-link ui-num-wrap" href={`/contracts/${current.id}`} target="_blank" rel="noopener noreferrer"
           title="Открыть карточку договора в новой вкладке">{currentText}</a>
      : <span className="muted-dash" title="Договор удалён из реестра или недоступен">{currentText}</span>
  }
  const choices = contractChoicesFor(contracts, req.counterparty_id, req.object_id, parties)
  if (!choices.length && !req.contract_id) {
    return (
      <span className="dcr-contract-none" title={req.object_id
        ? 'У контрагента заявки нет договоров по этому объекту в «Реестре по договорам»'
        : 'У контрагента заявки нет договоров в «Реестре по договорам»'}>нет договоров</span>
    )
  }
  return (
    <>
      <WrapSelect
        faceClassName={`dcr-material-select dcr-contract-select${req.contract_id ? '' : ' is-empty'}`}
        label={currentText || 'Выбрать'}
        value={req.contract_id || ''}
        onChange={(e) => onChange(e.target.value || null)}
        title={currentText ? `Договор ${currentText} — нажмите, чтобы сменить` : 'Выбрать договор из «Реестра по договорам»'}
        aria-label="Договор заявки"
      >
        <option value="">Не выбран</option>
        {/* Выбранный раньше договор другого объекта виден, но выбрать его снова нельзя. */}
        {req.contract_id && !choices.some(c => c.id === req.contract_id) && (
          <option value={req.contract_id} disabled>
            {currentText}{current && req.object_id && current.object_id && current.object_id !== req.object_id ? ' · другой объект' : ''}
          </option>
        )}
        {choices.map(c => (
          <option key={c.id} value={c.id}>
            {contractLabel(c)}{req.object_id && !c.object_id ? ' · объект не указан' : ''}
          </option>
        ))}
      </WrapSelect>
      {current && (
        <a className="dcr-contract-open" href={`/contracts/${current.id}`} target="_blank" rel="noopener noreferrer"
           title="Открыть карточку договора в новой вкладке" aria-label={`Открыть договор ${currentText}`}>
          <IconLink size={12} />
        </a>
      )}
    </>
  )
}

// «Занесена в ДС» под номером ДС: ДС реестра, в которое занесена заявка (ссылкой), а если не занесена, но у
// договора есть ДС с тем же номером, — с правом правки «связать». Остальное — в форме заявки.
function DcAmendmentMark({ req, contracts, contractsById, canEdit, onLink }) {
  if (req.amendment_id) {
    const doc = contractsById.get(req.amendment_id)
    return (
      <a className="dcr-in-ds" href={`/contracts/${req.amendment_id}`} target="_blank" rel="noopener noreferrer"
         title={`Заявка занесена в ${doc ? amendmentLabel(doc) : 'ДС'} — открыть в новой вкладке`}>
        <IconCheckMark size={11} /> в ДС
      </a>
    )
  }
  if (!canEdit || !contracts || !req.contract_id) return null
  const match = matchAmendment(req.ds_number, amendmentsOf(contracts, req.contract_id))
  if (!match) return null
  return (
    <button type="button" className="dcr-in-ds-link" onClick={() => onLink(match.id)}
      title={`В реестре договоров есть ${amendmentLabel(match)} этого договора — отметить, что заявка занесена в него`}>
      связать с ДС
    </button>
  )
}

function formatBytes(bytes) {
  if (bytes == null) return ''
  if (bytes === 0) return '0 Б'
  const units = ['Б', 'КБ', 'МБ', 'ГБ']
  let v = Number(bytes)
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

// «Комментарий» к статусу ОКС: правится прямо в ячейке, сохраняется при уходе из поля (Ctrl+Enter — тоже),
// Esc — отменить правку. Пока запись идёт, в поле — записываемый текст, а не прежний.
// missing — у проверки нужен комментарий (номер письма, срок…), а его нет: поле подсвечено.
const SUBMISSION_COMMENT_MAX = 2000 // ограничение в базе (миграция 20261108)
function SubmissionCommentInput({ value, hint, missing, onSave }) {
  const [draft, setDraft] = useState(null)
  const [pending, setPending] = useState(null)
  const cancelRef = useRef(false)
  // Строка ушла за край длинного списка или под фильтр с фокусом в поле — blur не приходит: пишем при снятии ячейки.
  const typedRef = useRef(null)
  const saveRef = useRef(onSave)
  saveRef.current = onSave
  useEffect(() => () => { if (typedRef.current !== null) saveRef.current(typedRef.current) }, [])
  return (
    <textarea
      className={`dcr-sub-comment${missing ? ' is-missing' : ''}`}
      rows={2}
      maxLength={SUBMISSION_COMMENT_MAX}
      value={draft ?? pending ?? (value || '')}
      placeholder={hint || '—'}
      title={missing ? `Укажите в комментарии: ${hint.toLowerCase()}` : undefined}
      aria-label={hint ? `Комментарий к статусу ОКС: ${hint.toLowerCase()}` : 'Комментарий к статусу ОКС'}
      onFocus={() => { cancelRef.current = false; setDraft(value || '') }}
      onChange={(e) => { typedRef.current = e.target.value; setDraft(e.target.value) }}
      onBlur={async (e) => {
        const next = e.target.value
        typedRef.current = null
        setDraft(null)
        if (cancelRef.current) return
        setPending(next)
        try { await onSave(next) } finally { setPending(null) }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { cancelRef.current = true; e.currentTarget.blur() }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur()
      }}
    />
  )
}

// Уже назначенный, но не входящий в список выбора — с пометкой: «не в списке» (настройка /admin → «Ответственные») или «из
// «Сотрудников»» (прежний контакт, заявку ещё не переназначили).
const renderResponsibleOption = (o) => (o.value
  ? <span className="fdrop-option-text">{o.label}{o.away && <small className="dcr-resp-away"> · {o.legacy ? 'из «Сотрудников»' : 'не в списке'}</small>}</span>
  : <span className="dcr-resp-option is-muted">{o.label}</span>)

// Ответственный заявки — под статусом: кто ведёт заявку по этапам. С правом правки — выбор с поиском прямо в строке, те же
// люди, что в форме заявки; без права и в «Удаленных» — только ФИО. value — id контакта, представляющего это ФИО.
function DcResponsiblePicker({ name, value, options, canEdit, onChange }) {
  const shown = (
    <>
      <span className="dcr-meta-icon" aria-hidden><IconUser size={12} /></span>
      {name
        ? <PersonName full={name} titlePrefix="Ответственный" />
        : <span className="muted-dash">Не назначен</span>}
    </>
  )
  if (!canEdit) return <div className="dcr-resp-line" title="Ответственный">{shown}</div>
  return (
    <div className="dcr-resp-line">
      <FilterDropdown
        className="dcr-req-resp-fdrop"
        label=""
        searchable
        searchPlaceholder="Поиск сотрудника…"
        allLabel="Не назначен"
        value={value}
        onChange={onChange}
        options={options}
        matchOption={matchPersonOption}
        renderOption={renderResponsibleOption}
        triggerTitle={name ? `Ответственный: ${name}. Нажмите, чтобы сменить` : 'Назначить ответственного'}
        formatTrigger={() => shown}
      />
    </div>
  )
}

// Ответственный за статус ОКС — под статусом: выбор только из «Отдела по удорожанию» (staff), с поиском. Назначенный
// раньше и ушедший из отдела виден по сохранённому ФИО, пока его не сменят. Без права правки — только ФИО.
function SubRespPicker({ req, staff, canEdit, loadError, loading = false, fromSettings = false, onChange }) {
  const name = req.submission_resp_name || ''
  const person = (full) => (
    <span className="dcr-resp-person">
      <span className="dcr-resp-avatar" aria-hidden>{initials(full)}</span>
      <PersonName full={full} className="dcr-resp-name" />
    </span>
  )
  if (!canEdit) {
    return name ? <div className="dcr-sub-resp" title={`Ответственный за статус ОКС: ${name}`}>{person(name)}</div> : null
  }
  const options = [{ value: '', label: 'Не назначен' }, ...staff.map(e => ({ value: e.user_id, label: e.display_name }))]
  if (req.submission_resp_user_id && !staff.some(e => e.user_id === req.submission_resp_user_id)) {
    options.push({ value: req.submission_resp_user_id, label: name || 'Сотрудник удалён', away: true })
  }
  return (
    <div className="dcr-sub-resp">
      <FilterDropdown
        className="dcr-resp-fdrop"
        label=""
        searchable
        searchPlaceholder="Поиск сотрудника…"
        allLabel="Не назначен"
        value={req.submission_resp_user_id || ''}
        onChange={onChange}
        options={options}
        triggerTitle={name
          ? `Ответственный за статус ОКС: ${name}. Сменить — сотрудник отдела по удорожанию`
          : 'Назначить ответственного за статус ОКС — сотрудника отдела по удорожанию'}
        formatTrigger={() => (name
          ? person(name)
          : <span className="dcr-resp-empty"><IconUser size={12} />Ответственный</span>)}
        renderOption={(o) => (o.value
          ? <span className="dcr-resp-person">
              <span className="dcr-resp-avatar" aria-hidden>{initials(o.label)}</span>
              <span className="dcr-resp-option">{o.label}{o.away && <small> · не в отделе</small>}</span>
            </span>
          : <span className="dcr-resp-option is-muted">Не назначен</span>)}
      />
      {loadError && <div className="dcr-resp-note">{loadError}</div>}
      {!loadError && !loading && staff.length === 0 && (
        <div className="dcr-resp-note">
          {fromSettings
            ? 'Выбрать не из кого — список задаёт администратор: «Администрирование» → «Ответственные»'
            : 'Нет пользователей с ролью «Отдел по удорожанию»'}
        </div>
      )}
    </div>
  )
}

// Ответственный СТО — под статусом СТО: выбор только из сотрудников сметно-технического отдела (list_sto_employees), с
// поиском, как «Ответственный СТО» в «ВОРах и РД». Назначенный раньше и ушедший из отдела виден по сохранённому ФИО.
function StoRespPicker({ req, staff, canEdit, loadError, onChange }) {
  const name = req.sto_name || ''
  const person = (full) => (
    <span className="dcr-resp-person">
      <span className="dcr-resp-avatar" aria-hidden>{initials(full)}</span>
      <PersonName full={full} className="dcr-resp-name" />
    </span>
  )
  if (!canEdit) {
    return (
      <div className="dcr-sub-resp" title={name ? `Ответственный СТО: ${name}` : 'Ответственный СТО не назначен'}>
        {name ? person(name) : <span className="dcr-resp-empty"><IconUser size={12} />Не назначен</span>}
      </div>
    )
  }
  const options = [{ value: '', label: 'Не назначен' }, ...staff.map(e => ({ value: e.user_id, label: e.display_name }))]
  if (req.sto_user_id && !staff.some(e => e.user_id === req.sto_user_id)) {
    options.push({ value: req.sto_user_id, label: name || 'Сотрудник удалён', away: true })
  }
  return (
    <div className="dcr-sub-resp">
      <FilterDropdown
        className="dcr-resp-fdrop"
        label=""
        searchable
        searchPlaceholder="Поиск сотрудника СТО…"
        allLabel="Не назначен"
        value={req.sto_user_id || ''}
        onChange={onChange}
        options={options}
        matchOption={matchPersonOption}
        triggerTitle={name ? `Ответственный СТО: ${name}. Сменить — сотрудник СТО` : 'Назначить ответственного СТО'}
        formatTrigger={() => (name
          ? person(name)
          : <span className="dcr-resp-empty"><IconUser size={12} />Ответственный</span>)}
        renderOption={(o) => (o.value
          ? <span className="dcr-resp-person">
              <span className="dcr-resp-avatar" aria-hidden>{initials(o.label)}</span>
              <span className="dcr-resp-option">{o.label}{o.away && <small> · не в отделе</small>}</span>
            </span>
          : <span className="dcr-resp-option is-muted">Не назначен</span>)}
      />
      {loadError && <div className="dcr-resp-note">{loadError}</div>}
    </div>
  )
}

// Фильтр «Ответственный за статус ОКС». На компьютере (inHeader) кнопка фильтра — само название столбца «Статус ОКС»
// (решение 30.10.2026: отдельной плашки «Ответственный» нет): нажатие открывает список ответственных; выбран — название
// акцентом, под ним — кто выбран и крестик сброса. На телефоне шапки нет — в панели фильтров. value — id сотрудников и
// NO_SUBMISSION_RESP; пусто — фильтр не применён. С 24.11.2026 у названия значок человека: воронка рядом — фильтр по самому
// статусу (SubStatusFilter); extra — она, ставится в строку с названием, extraChosen — её выбранное, под выбранным ответственным.
function SubRespFilter({ value, onChange, options, inHeader = false, extra = null, extraChosen = null }) {
  const active = value.length > 0
  const names = value.map(v => options.find(o => o.value === v)?.name).filter(Boolean)
  const shown = names.length === 1 ? names[0] : `Ответственных: ${value.length}`
  const dropdown = (
    <FilterDropdown
      className={inHeader ? 'dcr-th-fdrop' : ''}
      label=""
      multiple
      searchable
      searchPlaceholder="Поиск сотрудника…"
      allLabel="Все ответственные"
      icon={inHeader ? null : <IconUser size={15} />}
      value={value}
      onChange={onChange}
      options={options}
      triggerTitle={active
        ? `Статус ОКС — фильтр по ответственному: ${names.join(', ')}`
        : 'Статус ОКС — нажмите, чтобы отобрать заявки по ответственному'}
      formatTrigger={() => (inHeader
        ? <><span className="dcr-th-sub-title">Статус ОКС</span><IconUser size={11} /></>
        : active
          ? <><span className="ui-sr-only">Ответственный за статус ОКС: </span>{shown}</>
          : 'Все ответственные ОКС')}
    />
  )
  if (!inHeader) return dropdown
  return (
    <span className={`dcr-th-sub${active ? ' is-active' : ''}`}>
      <span className="dcr-th-sub-line">{dropdown}{extra}</span>
      {active && (
        <span className="dcr-th-sub-chosen">
          <span className="dcr-th-sub-who">
            {names.length === 1 && value[0] !== NO_SUBMISSION_RESP ? <PersonName full={names[0]} /> : shown}
          </span>
          <button
            type="button"
            className="dcr-th-sub-clear"
            onClick={() => onChange([])}
            aria-label="Сбросить фильтр по ответственному за статус ОКС"
            title="Сбросить фильтр: все ответственные"
          >
            <IconClose size={10} />
          </button>
        </span>
      )}
      {extraChosen}
    </span>
  )
}

// Фильтр по самому «Статусу ОКС» (24.11.2026, просьба пользователя: в заголовке был только фильтр по ответственному — нужен и по
// статусу, вторым, вместе с ним). На компьютере (inHeader) — значок воронки рядом с названием столбца, выбранное — строкой под
// ним с крестиком сброса (chosen); на телефоне — в панели фильтров. value — значения submission_check (SUBMISSION_OPTIONS). В
// заголовке у кнопки только значок: имя для диктора — из подсказки (title), текст заголовка остаётся «Статус ОКС».
function SubStatusFilter({ value, onChange, options, inHeader = false }) {
  const active = value.length > 0
  const names = value.map(v => SUBMISSION_LABEL[v]).filter(Boolean)
  const shown = names.length === 1 ? names[0] : `Статусов ОКС: ${value.length}`
  return (
    <FilterDropdown
      className={inHeader ? 'dcr-th-fdrop dcr-th-status-fdrop' : ''}
      label=""
      multiple
      allLabel="Все статусы ОКС"
      icon={inHeader ? null : <IconFilter size={15} />}
      value={value}
      onChange={onChange}
      options={options}
      triggerTitle={active
        ? `Статус ОКС — фильтр по статусу: ${names.join(', ')}`
        : 'Статус ОКС — фильтр по статусу: нажмите, чтобы отобрать заявки'}
      formatTrigger={() => (inHeader
        ? <IconFilter size={11} />
        : active ? <><span className="ui-sr-only">Статус ОКС: </span>{shown}</> : 'Все статусы ОКС')}
    />
  )
}
function SubStatusChosen({ value, onChange }) {
  if (!value.length) return null
  const names = value.map(v => SUBMISSION_LABEL[v]).filter(Boolean)
  return (
    <span className="dcr-th-sub-chosen dcr-th-status-chosen">
      <span className="dcr-th-sub-who" title={names.join(', ')}>{names.length === 1 ? names[0] : `Статусов: ${value.length}`}</span>
      <button
        type="button"
        className="dcr-th-sub-clear"
        onClick={() => onChange([])}
        aria-label="Сбросить фильтр по статусу ОКС"
        title="Сбросить фильтр: все статусы ОКС"
      >
        <IconClose size={10} />
      </button>
    </span>
  )
}

// Фильтр по ответственному заявки. Ответственный показан в столбце «Объект» — на компьютере (inHeader) фильтр там же, в
// заголовке (24.12.2026, просьба пользователя): значок человека рядом с названием, выбранное — строкой под ним с крестиком.
// Название «Объект» — просто текст: фильтр по объекту — в панели. На телефоне шапки нет — фильтр в панели. value — ключи
// dcResponsibleResolver и NO_RESPONSIBLE («Не назначен»); пусто — фильтр не применён.
function RespFilter({ value, onChange, options, inHeader = false }) {
  const active = value.length > 0
  const names = value.map(v => options.find(o => o.value === v)?.name).filter(Boolean)
  const shown = names.length === 1 ? names[0] : `Ответственных: ${value.length}`
  const dropdown = (
    <FilterDropdown
      className={inHeader ? 'dcr-th-fdrop dcr-th-status-fdrop' : ''}
      label=""
      multiple
      searchable
      searchPlaceholder="Поиск сотрудника…"
      allLabel="Все ответственные"
      icon={inHeader ? null : <IconUser size={15} />}
      value={value}
      onChange={onChange}
      options={options}
      matchOption={matchPersonOption}
      triggerTitle={active
        ? `Фильтр по ответственному за заявку: ${names.join(', ')}`
        : 'Фильтр по ответственному за заявку: нажмите, чтобы отобрать заявки'}
      formatTrigger={() => (inHeader
        ? <IconUser size={12} />
        : active ? <><span className="ui-sr-only">Ответственный: </span>{shown}</> : 'Все ответственные')}
    />
  )
  if (!inHeader) return dropdown
  return (
    <span className="dcr-th-sub dcr-th-sub-plain dcr-th-resp">
      <span className="dcr-th-sub-line">
        <span className="dcr-th-sub-title">Объект</span>
        {dropdown}
      </span>
      {active && (
        <span className="dcr-th-sub-chosen">
          <span className="dcr-th-sub-who" title={names.join(', ')}>
            {names.length === 1 && value[0] !== NO_RESPONSIBLE ? <PersonName full={names[0]} /> : shown}
          </span>
          <button
            type="button"
            className="dcr-th-sub-clear"
            onClick={() => onChange([])}
            aria-label="Сбросить фильтр по ответственному за заявку"
            title="Сбросить фильтр: все ответственные"
          >
            <IconClose size={10} />
          </button>
        </span>
      )}
    </span>
  )
}

function DcRequestsPage() {
  const { user, userProfile, canEdit, isAdmin, isSuperAdmin, role, roleLabels, scopedObjectIds } = useRole()
  // Всплывающие списки фильтров и окошко срока рисуются в <body>.
  useBodyClass('ui-work-portal')
  // Телефон: список заявок рендерим карточками вместо широкой таблицы
  const isPhone = useIsPhone()
  // task 333: гейт add/edit/delete и inline-editing на этой странице.
  // Сам факт показа страницы контролируется EmployeeLayout (по App.jsx).
  const canEditDc = canEdit('dc_requests')
  // Пока заявка на сверке с договором, двигать её дальше может только юрист:
  // это его этап, и решение «соответствует договору» принимает он. Остальные
  // статусы переключает любой, у кого есть право на раздел.
  const canLeaveContractCheck = isAdmin || isSuperAdmin || role === 'lawyer'
  const canChangeStatus = (currentStatus) => (
    canEditDc && (currentStatus !== 'contract_check' || canLeaveContractCheck)
  )

  // Только сохранённое в базе. ref — чтобы перенос на доске считал место по строкам, не дожидаясь отрисовки.
  const [requests, setRequestsState] = useState([])
  const requestsRef = useRef(requests)
  const setRequests = useCallback((next) => {
    requestsRef.current = typeof next === 'function' ? next(requestsRef.current) : next
    setRequestsState(requestsRef.current)
  }, [])
  // Счётчик правок: список, прочитанный до правки или во время неё, не применяется (fetchRequests).
  const [edits] = useState(createEditTracker)
  const write = (query) => edits.run(() => query)
  const readSeqRef = useRef(0)
  const readAtRef = useRef(0)
  const [objects, setObjects] = useState([])
  const [counterparties, setCounterparties] = useState([])
  // Руководитель контрагента (гендиректор из контактов карточки) — подпись в выборе контрагента рядом с ИНН.
  const [cpHeads, setCpHeads] = useState(() => new Map())
  const [contacts, setContacts] = useState([])
  const [loading, setLoading] = useState(false)
  // Заявки хоть раз загружены: «Загрузка…» вместо таблицы — только до этого. Перечитывание после правки таблицу
  // не убирает — иначе страница прыгала наверх.
  const [requestsLoaded, setRequestsLoaded] = useState(false)

  // Вкладка, поиск, фильтры и раскрытые списки файлов — как были до обновления страницы (utils/dcRequestView.js).
  const [savedView] = useState(() => readDcView(sessionStore(), TABS.map(t => t.key)))
  const [tab, setActiveTab] = useState(savedView.tab)
  // Вид раздела: доска (открывается первой, решение владельца 29.12.2026) или реестр; выбор — в браузере. Вкладка статуса — дело реестра: на
  // доске видны все заявки или «Удалённые» (своё состояние, не запоминается). Выбор пишется только по нажатию: временная замена (набора
  // нет в базе, переход из карточки контрагента) его не стирает.
  const [view, setView] = useState(() => (readStored(KEYS.view, 'board') === 'list' ? 'list' : 'board'))
  const isBoard = view === 'board'
  const [boardDeleted, setBoardDeleted] = useState(false)
  const activeTab = isBoard ? (boardDeleted ? 'deleted' : 'all') : tab
  const [savedSet, setSavedSet] = useState(() => readStored(KEYS.set, 'stage'))
  const [hideDone, setHideDone] = useState(() => readStored(KEYS.hide, false) === true)
  const [detailId, setDetailId] = useState(null)
  // Обсуждение заявок — на доске и в её окне; в реестре окна заявки нет.
  const talk = useDcRequestTalk({ myId: user?.id || null, enabled: isBoard, openId: detailId })
  const [filterDeadline, setFilterDeadline] = useState(savedView.deadlines[0] || '')
  const chooseView = (next) => { setView(next); setBoardDeleted(false); setDetailId(null); writeStored(KEYS.view, next) }
  const chooseSet = (key) => { setSavedSet(key); writeStored(KEYS.set, key) }
  const toggleHideDone = () => { setHideDone(!hideDone); writeStored(KEYS.hide, !hideDone) }
  // Наборы СТО и ОКС — когда в базе есть их колонки; это видно только по загруженным заявкам.
  const setList = (requests.length ? availableSetKeys({ sto: hasStoColumns(requests), oks: hasSubmissionColumns(requests) }) : SET_KEYS).join()
  const sets = useMemo(() => setList.split(','), [setList])
  const setKey = sets.includes(savedSet) ? savedSet : 'stage'

  const [showModal, setShowModal] = useState(false)
  const [editing, setEditing] = useState(null)
  const [formData, setFormData] = useState(EMPTY_FORM)
  // task 434: пока идёт запись, форма заблокирована — иначе повторный клик по
  // «Добавить» успевал создать вторую заявку до закрытия модалки.
  // Состояние — для вида кнопок, ref — для самой защиты: два быстрых клика могут
  // попасть в один рендер, и оба обработчика увидели бы saving === false.
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  // id заявки, чей путь только что скопирован — на пару секунд меняем иконку.
  const [copiedPathId, setCopiedPathId] = useState(null)
  // Инлайн-правка пути к папке прямо в таблице: { id, draft } | null.
  const [pathEdit, setPathEdit] = useState(null)
  const [savingPath, setSavingPath] = useState(false)
  // task 314: поиск контрагента в модалке.
  const [cpSearch, setCpSearch] = useState('')
  const [cpDropdownOpen, setCpDropdownOpen] = useState(false)
  // Активный пункт списка для навигации клавишами ↑/↓/Enter.
  const [cpHighlight, setCpHighlight] = useState(0)
  // task 365 + 366: какая заявка сейчас в inline-popover для редактирования срока,
  //   и куда привязан popover (rect триггерной кнопки). Popover рендерится через
  //   portal, поэтому anchor нужен для расчёта fixed-координат.
  const [deadlinePopover, setDeadlinePopover] = useState(null) // { id, rect } | null

  const [searchQuery, setSearchQuery] = useState(savedView.search)
  // Фильтры в тулбаре: множественный выбор (пустой массив = фильтр не применён).
  const [filterStatuses, setFilterStatuses] = useState(savedView.statuses)
  const [filterObjectIds, setFilterObjectIds] = useState(savedView.objects)
  const [filterCounterpartyIds, setFilterCounterpartyIds] = useState(savedView.counterparties)
  const [filterResponsibleIds, setFilterResponsibleIds] = useState(savedView.responsibles)
  // История изменений: заявка, чья история открыта (или null) + её записи.
  const [historyFor, setHistoryFor] = useState(null)
  const [historyRows, setHistoryRows] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  // Фильтр по подразделению (коды подразделений ВОР, NO_VOR_DIVISION — «Не указано»).
  const [filterDivisions, setFilterDivisions] = useState(savedView.divisions)
  // Фильтр «Ответственный за статус ОКС» (id сотрудников, NO_SUBMISSION_RESP — не назначен) — в заголовке столбца.
  const [filterSubResps, setFilterSubResps] = useState(savedView.subResps)
  // Фильтр по самому статусу ОКС (значения submission_check) — в заголовке столбца рядом с фильтром по ответственному.
  const [filterSubChecks, setFilterSubChecks] = useState(savedView.subChecks)
  // Сотрудники для выбора ответственного за статус ОКС (справочник employee_directory; роль — на странице).
  const [employees, setEmployees] = useState([])
  const [employeesError, setEmployeesError] = useState('')
  // Кого можно выбрать — настройка /admin → «Ответственные» (миграция 20270313, решение 08.12.2026); без неё (нет функции,
  // аварийный откат) — прежние правила: «Отдел по удорожанию» из справочника, СТО — list_sto_employees, ответственный заявки —
  // «Инженер ОСП» по ФИО среди пользователей.
  const subCandidates = useResponsibleCandidates('dc_request_submission_resp')
  const costIncreaseStaff = useMemo(() => (subCandidates.missing ? costIncreaseEmployees(employees, roleLabels) : subCandidates.list),
    [subCandidates, employees, roleLabels])
  const subStaffError = subCandidates.missing ? employeesError : subCandidates.error
  // Статус ОКС, комментарий к нему и ответственного меняет только «Отдел по удорожанию» (решение 30.10.2026; база
  // проверяет то же — миграция 20261118). Его сотрудник, сменивший статус, сам становится ответственным.
  const isCostIncreaseUser = isCostIncreaseRole(role, roleLabels?.[role])
  // «Статус СТО» (миграция 20270311): меняют те, кто правит заявки, и сотрудники СТО (решение 03.12.2026; шлюз —
  // то же правило). Список СТО для выбора ответственного — только тем, кто может его менять.
  const isStoUser = isStoRole(role, roleLabels?.[role])
  const [stoStaff, setStoStaff] = useState([])
  const [stoStaffError, setStoStaffError] = useState('')
  const stoCandidates = useResponsibleCandidates('dc_request_sto', { enabled: hasStoColumns(requests) && (canEditDc || isStoUser) })
  const stoList = stoCandidates.missing ? stoStaff : stoCandidates.list
  const stoError = stoCandidates.missing ? stoStaffError : stoCandidates.error
  // Ответственный заявки — пользователь портала, когда в базе есть колонки 20270313 (иначе — контакт «Сотрудников»).
  const respUserEnabled = hasResponsibleUserColumns(requests)
  const respCandidates = useResponsibleCandidates('dc_request_responsible', { enabled: respUserEnabled && canEditDc })
  // Итоговые документы заявки свёрнуты; раскрытые — по id заявки (до перезагрузки страницы).
  const [openFinalDocs, setOpenFinalDocs] = useState(() => new Set())
  const toggleFinalDocs = (id) => setOpenFinalDocs(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  // Договоры и ДС реестра «Договоры и ДС» для выбора договора заявки (миграция 20261109): живые документы
  // и стороны договоров с несколькими контрагентами. null — ещё не загружены (автоподстановка ждёт).
  const [contracts, setContracts] = useState(null)
  const [contractParties, setContractParties] = useState(() => new Map())
  // Договор и ДС в форме выбраны руками — больше не подставляются сами.
  const [linkTouched, setLinkTouched] = useState({ contract: false, amendment: false })
  const contractsById = useMemo(() => new Map((contracts || []).map(c => [c.id, c])), [contracts])
  // Колонки договора, ДС и подразделения — когда они есть в базе (миграция 20261109): select * их отдаёт.
  const linkEnabled = requests.some(r => r.contract_id !== undefined)
  // Колонки «ДС подрядчика» и сумм ВОР (миграция 20270104): без них — только верхняя часть блока сумм.
  const amountColumns = hasAmountColumns(requests)

  // task 310 — статус в виде клик-попапа. statusPopoverUp — открыть вверх: внизу блока таблицы меню не помещается
  // (таблица прокручивается в своём блоке под закреплённой шапкой).
  const [statusPopoverFor, setStatusPopoverFor] = useState(null)
  const [statusPopoverUp, setStatusPopoverUp] = useState(false)
  const toggleStatusPopover = (e, reqId) => {
    if (statusPopoverFor === reqId) { setStatusPopoverFor(null); return }
    const chip = e.currentTarget.getBoundingClientRect()
    const box = e.currentTarget.closest('.table-container')?.getBoundingClientRect()
    const below = box ? box.bottom - chip.bottom : Infinity
    setStatusPopoverUp(below < STATUS_POPOVER_SPACE && chip.top - box.top > below)
    setStatusPopoverFor(reqId)
  }

  // Окно «Результат проверки по договору»:
  //   { requestId, nextStatus, verdict, notes } | null
  // nextStatus — статус, на который переключались, когда результат ещё не был
  // зафиксирован: сохраняем исход и сразу двигаем заявку дальше.
  const [verdictModal, setVerdictModal] = useState(null)
  const [verdictSaving, setVerdictSaving] = useState(false)

  // task 310 — документы заявки.
  // docsByReq: Map<requestId, s3_documents[]> — без файлов обсуждения: их число — отдельно, для скрепки на карточке доски.
  const [docsByReq, setDocsByReq] = useState(() => new Map())
  const [chatFileCounts, setChatFileCounts] = useState(() => new Map())
  // Файлы загружены (или загрузка не удалась) — до этого ссылку ?file= из выгрузки не разбираем.
  const [docsLoaded, setDocsLoaded] = useState(false)
  // Растёт при каждой своей загрузке и удалении файла: список с сервера, прочитанный до этого, устарел и
  // затёр бы только что приложенный файл.
  const docsEpochRef = useRef(0)
  const docsReadAtRef = useRef(0)
  const [expandedDocs, setExpandedDocs] = useState(() => new Set(savedView.expanded))
  // Заявки с раскрытым примечанием (полоса под строкой).
  const [openNotes, setOpenNotes] = useState(() => new Set(savedView.notesOpen))
  // Набранное и не сохранённое — у страницы, а не в поле: поле снимается вместе со строкой.
  const { draftOf: noteDraftOf, setDraft: setNoteDraft, unsavedIds: unsavedNotes } = useNoteDrafts(user?.id)
  // Модалка загрузки документа: { requestId, file, description } | null
  const [docUpload, setDocUpload] = useState(null)
  const [docUploadBusy, setDocUploadBusy] = useState(false)
  // «.md» файла заявки, открытый в просмотре (RequestDocs → DocCheckMdPreview).
  const [mdPreview, setMdPreview] = useState(null)
  // Документ открытый в превью (S3DocumentPreview).
  const [previewDoc, setPreviewDoc] = useState(null)
  // Ссылка на файл из выгрузки в Excel: /dc-requests?file=<id s3_documents>.
  const [searchParams, setSearchParams] = useSearchParams()
  const fileParam = searchParams.get(DC_FILE_PARAM)
  // «Документы раздела» — окно с материалами (шаблон «Было-Стало»), как у тендеров.
  const [showSectionDocs, setShowSectionDocs] = useState(false)

  // task 324: ссылка на общую таблицу с отделами. Хранится в app_settings
  // под ключом 'dc_requests_external_link'. Редактируется через модалку.
  const [externalLink, setExternalLink] = useState('')
  const [showLinkModal, setShowLinkModal] = useState(false)
  const [linkInput, setLinkInput] = useState('')

  useEffect(() => {
    fetchRequests()
    fetchObjects()
    fetchCounterparties()
    fetchCounterpartyHeads()
    fetchContacts()
    fetchAllDocs()
    fetchExternalLink()
    fetchContracts()
    fetchEmployees()
      .then(list => setEmployees(list || []))
      .catch(err => setEmployeesError(`Список сотрудников не загрузился: ${err?.message || err}`))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    writeDcView({
      tab, deadlines: [filterDeadline], search: searchQuery, statuses: filterStatuses, objects: filterObjectIds,
      counterparties: filterCounterpartyIds, responsibles: filterResponsibleIds, divisions: filterDivisions,
      subResps: filterSubResps, subChecks: filterSubChecks, expanded: [...expandedDocs], notesOpen: [...openNotes],
    })
  }, [tab, filterDeadline, searchQuery, filterStatuses, filterObjectIds, filterCounterpartyIds, filterResponsibleIds, filterDivisions,
    filterSubResps, filterSubChecks, expandedDocs, openNotes])

  // Прокрутку возвращаем, когда высота строк окончательная: заявки, их файлы и договоры (подписи договоров).
  // На компьютере прокручивается таблица под закреплённой шапкой, на телефоне — страница.
  // На доске положение реестра не пишется и возвращается, когда он снова на экране.
  const pageRef = useScrollMemory(DC_SCROLL_KEY, requestsLoaded && docsLoaded && contracts !== null, '.table-container', isBoard)

  // Файлы, приложенные коллегами, — без обновления страницы: при возврате на вкладку браузера, не чаще раза в минуту.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - docsReadAtRef.current < 60000) return
      fetchAllDocs()
    }
    document.addEventListener('visibilitychange', onVisible)
    // fetchAllDocs из первой отрисовки годится: читает только ref и сеттеры.
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  // Доска: заявки коллег — при возврате на вкладку браузера, не чаще раза в минуту и не посреди переноса, записи или открытой формы.
  const refreshBoardRef = useRef(null)
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') refreshBoardRef.current?.() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  // Ссылка из карточки контрагента: /dc-requests?counterparty=<id> — реестр сразу с фильтром по контрагенту
  // (прочие фильтры и поиск, оставшиеся с прошлого раза, сняты — иначе заявки контрагента могли не показаться).
  const counterpartyParam = searchParams.get('counterparty')
  useEffect(() => {
    if (!counterpartyParam) return
    setFilterCounterpartyIds([counterpartyParam])
    setFilterStatuses([])
    setFilterObjectIds([])
    setFilterResponsibleIds([])
    setFilterDivisions([])
    setFilterSubResps([])
    setFilterDeadline('')
    setSearchQuery('')
    // Вкладка статуса — реестра: на доске выключаются только её «Удалённые».
    if (isBoard) setBoardDeleted(false)
    else setActiveTab('all')
    // Только на это открытие: заявки контрагента могут быть все завершены; сохранённый выбор не меняется.
    setHideDone(false)
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('counterparty')
      return next
    }, { replace: true })
  }, [counterpartyParam, setSearchParams, isBoard])

  // Закрытие попапа статуса по клику вне его.
  useEffect(() => {
    if (!statusPopoverFor) return
    const onMousedown = (e) => {
      if (!e.target.closest('.dcr-status-wrap')) setStatusPopoverFor(null)
    }
    // Откладываем на тик, чтобы открывающий клик не закрыл попап мгновенно.
    const t = setTimeout(() => document.addEventListener('mousedown', onMousedown), 0)
    return () => { clearTimeout(t); document.removeEventListener('mousedown', onMousedown) }
  }, [statusPopoverFor])

  // Ссылка из выгрузки в Excel открывает файл в окне просмотра (не PDF и не картинка — там же «Скачать»).
  // Файл — только заявки из реестра этого пользователя (с учётом его объектов). Параметр убираем сразу,
  // чтобы обновление страницы не открывало окно снова.
  useEffect(() => {
    if (!fileParam || !requestsLoaded || loading || !docsLoaded) return
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete(DC_FILE_PARAM)
      return next
    }, { replace: true })
    const doc = [...docsByReq.values()].flat().find(d => d.id === fileParam)
    if (!doc || !requests.some(r => r.id === doc.owner_id)) {
      alert('Файл не найден: его удалили или заявка вам недоступна.')
      return
    }
    setExpandedDocs(prev => new Set(prev).add(doc.owner_id))
    setPreviewDoc(doc)
  }, [fileParam, requestsLoaded, loading, docsLoaded, docsByReq, requests, setSearchParams])

  // Перечитывание не затирает более новую правку: пока есть незаконченные записи — ждём; правка началась или закончилась во время
  // чтения — читаем заново. Применяет только последнее начатое чтение.
  const fetchRequests = async () => {
    const seq = ++readSeqRef.current
    const stale = () => seq !== readSeqRef.current
    try {
      setLoading(true)
      for (;;) {
        await edits.idle()
        if (stale()) return
        const epoch = edits.epoch()
        readAtRef.current = Date.now()
        // Постранично: без .range() PostgREST отдаёт первые 1000 строк, и пропадали бы самые новые заявки.
        const data = await fetchAllRows((from, to) => {
          let query = db
            .from('dc_requests')
            .select(`
              *,
              objects(id, name),
              counterparties(id, name, inn),
              responsible:contacts!responsible_contact_id(id, full_name),
              dc_request_tasks(id, task_text, response_text, is_completed, order_number, created_at, created_by_name, responded_by_name, responded_at)
            `)
          // Скоуп по объектам: сотрудник видит только заявки своих объектов.
          if (scopedObjectIds.length > 0) query = query.in('object_id', scopedObjectIds)
          // task 325: хронология добавления — старые сверху, новые внизу. «№» — постоянный номер
          // заявки (withRequestNumbers), а не номер строки: при смене вкладки и фильтров не меняется.
          return query.order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to)
        })
        if (stale()) return
        if (edits.epoch() !== epoch) continue
        const sorted = data.map(r => ({
          ...r,
          dc_request_tasks: (r.dc_request_tasks || []).sort(
            (a, b) => (a.order_number || 0) - (b.order_number || 0)
          ),
        }))
        setRequests(withRequestNumbers(sorted))
        return
      }
    } catch (err) {
      console.error('Ошибка загрузки заявок на ДС:', err.message)
    } finally {
      if (!stale()) {
        setLoading(false)
        setRequestsLoaded(true)
      }
    }
  }

  const fetchObjects = async () => {
    // Оба отдела: основное строительство И гарантийный отдел. Сортируем по статусу
    // ('main_construction' < 'warranty_service'), затем по имени — в пикере ОС идут первыми.
    const { data, error } = await db
      .from('objects')
      .select('id, name, status')
      .order('status', { ascending: true })
      .order('name', { ascending: true })
    if (!error) setObjects(data || [])
  }

  const fetchCounterparties = async () => {
    // Постранично: PostgREST отдаёт максимум 1000 строк, а контрагентов уже больше —
    // без пагинации обрезался хвост сортировки по названию (буква «Ф» и далее,
    // из-за чего не находился «Фортекс»). Тай-брейк по id: имена неуникальны.
    const PAGE = 1000
    const rows = []
    try {
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db
          .from('counterparties')
          .select('id, name, inn')
          .is('deleted_at', null)   // удалённых не предлагаем к выбору
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1)
        if (error) throw error
        if (data?.length) rows.push(...data)
        if (!data || data.length < PAGE) break
      }
      setCounterparties(rows)
    } catch (error) {
      console.error('Ошибка загрузки контрагентов:', error.message)
    }
  }

  // Отдельно от списка контрагентов: не прочитались — список работает, только без подписи руководителя.
  const fetchCounterpartyHeads = async () => {
    try {
      const rows = await fetchAllRows((from, to) => db
        .from('counterparty_contacts')
        .select('id, counterparty_id, full_name, position, updated_at')
        .or(HEAD_POSITION_FILTER)
        .order('id', { ascending: true })
        .range(from, to))
      setCpHeads(counterpartyHeads(rows))
    } catch (error) {
      console.error('Ошибка загрузки руководителей контрагентов:', error?.message || error)
    }
  }

  const fetchContacts = async () => {
    const { data, error } = await db
      .from('contacts')
      .select('id, full_name, position')
      .order('full_name', { ascending: true })
    if (!error) setContacts(data || [])
  }

  // Договоры и ДС для выбора договора заявки: только нужные колонки, удалённые не предлагаются. Сбой — заявки
  // работают, договор выбрать нельзя (в форме — подсказка).
  const fetchContracts = async () => {
    try {
      const page = (table, cols, filter = (q) => q) => fetchAllRowsParallel((from, to, withCount) => filter(db
        .from(table)
        .select(cols, withCount ? { count: 'exact' } : undefined))
        .order('id', { ascending: true })
        .range(from, to))
      const [docs, parties] = await Promise.all([
        page('contracts', 'id, display_id, record_type, deleted_at, status, counterparty_id, object_id, contract_number, contract_date, parent_contract_id, root_contract_id',
          (q) => q.is('deleted_at', null)),
        page('contract_counterparties', 'id, contract_id, counterparty_id').catch(() => []),
      ])
      const byContract = new Map()
      for (const p of parties) {
        if (!byContract.has(p.contract_id)) byContract.set(p.contract_id, new Set())
        byContract.get(p.contract_id).add(p.counterparty_id)
      }
      setContractParties(byContract)
      setContracts(docs)
    } catch (err) {
      console.error('Ошибка загрузки договоров для заявок на ДС:', err?.message || err)
      setContracts([])
    }
  }

  // task 324: ссылка на общую таблицу с отделами.
  const fetchExternalLink = async () => {
    try {
      const { data, error } = await db
        .from('app_settings')
        .select('value')
        .eq('key', 'dc_requests_external_link')
        .maybeSingle()
      if (error) throw error
      setExternalLink(data?.value || '')
    } catch (err) {
      console.warn('Не удалось загрузить ссылку на общую таблицу (app_settings?):', err.message)
      setExternalLink('')
    }
  }

  const openLinkEditor = () => {
    setLinkInput(externalLink || '')
    setShowLinkModal(true)
  }

  const saveExternalLink = async (e) => {
    e.preventDefault()
    const value = linkInput.trim() || null
    try {
      const { error } = await db
        .from('app_settings')
        .upsert({ key: 'dc_requests_external_link', value, updated_at: new Date().toISOString() })
      if (error) throw error
      setExternalLink(value || '')
      setShowLinkModal(false)
    } catch (err) {
      alert('Не удалось сохранить ссылку: ' + (err.message || err))
    }
  }

  // Все документы всех заявок — в Map по owner_id. Постранично: без .range() PostgREST отдаёт первые 1000 строк, и
  // когда файлов заявок стало больше (15.10.2026 — 892, 27.10 — за тысячу), самые новые после обновления страницы
  // пропадали из реестра, хотя в базе и хранилище были.
  // Пока читали, свой файл загрузили или удалили — список устарел, читаем заново (иначе он затёр бы этот файл).
  const fetchAllDocs = async () => {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const epoch = docsEpochRef.current
        const startedAt = Date.now()
        // Хронологический порядок: первый загруженный — наверху, новые — снизу.
        const rows = await fetchAllRowsParallel((from, to, withCount) => db
          .from('s3_documents')
          .select('*', withCount ? { count: 'exact' } : undefined)
          .eq('owner_type', 'dc_request')
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to))
        if (docsEpochRef.current !== epoch) continue
        docsReadAtRef.current = startedAt
        const { docs, chatCounts } = splitChatFiles(rows)
        setDocsByReq(groupDocsByRequest(docs))
        setChatFileCounts(chatCounts)
        return
      }
    } catch (err) {
      console.error('Ошибка загрузки документов заявок:', err.message)
    } finally {
      setDocsLoaded(true)
    }
  }

  // Договор и ДС формы подставляются сами, пока их не выбрали руками: договор — единственный договор контрагента
  // по объекту, ДС — ДС этого договора с тем же номером, что «№ ДС». Договор не того контрагента и ДС не того
  // договора снимаются. Пока договоры не загрузились, форма ничего не подставляет и не снимает.
  const withAutoLinks = (next, touched = linkTouched) => {
    if (!contracts) return next
    const out = { ...next }
    const choices = contractChoicesFor(contracts, out.counterparty_id, out.object_id, contractParties)
    let contractTouched = touched.contract
    if (out.contract_id && !choices.some(c => c.id === out.contract_id)) { out.contract_id = ''; contractTouched = false }
    if (!contractTouched) out.contract_id = autoContractFor(contracts, out.counterparty_id, out.object_id, contractParties)?.id || ''
    const amendments = amendmentsOf(contracts, out.contract_id)
    if (out.amendment_id && !amendments.some(a => a.id === out.amendment_id)) out.amendment_id = ''
    if (!touched.amendment) out.amendment_id = matchAmendment(out.ds_number, amendments)?.id || ''
    return out
  }
  const updateForm = (patch, touched = linkTouched) => setFormData(prev => withAutoLinks({ ...prev, ...patch }, touched))

  const handleInputChange = (e) => {
    const { name, value } = e.target
    if (name === 'contract_id' || name === 'amendment_id') {
      const touched = { ...linkTouched, [name === 'contract_id' ? 'contract' : 'amendment']: true }
      setLinkTouched(touched)
      updateForm({ [name]: value }, touched)
      return
    }
    if (name === 'ds_number') { updateForm({ ds_number: value }); return }
    setFormData(prev => ({ ...prev, [name]: value }))
  }

  const handleAddNew = () => {
    setEditing(null)
    setLinkTouched({ contract: false, amendment: false })
    setFormData(EMPTY_FORM)
    setCpSearch('')
    setCpDropdownOpen(false)
    setShowModal(true)
  }

  const handleEdit = (req) => {
    setEditing(req)
    setFormData({
      object_id: req.object_id || '',
      counterparty_id: req.counterparty_id || '',
      ds_number: req.ds_number || '',
      works_description: req.works_description || '',
      responsible_contact_id: req.responsible_contact_id || '',
      responsible_user_id: responsibleValue(req),
      folder_path: req.folder_path || '',
      status: req.status || 'contract_check',
      expected_approval_date: req.expected_approval_date || '', // task 365
      amount_before: req.amount_before != null ? String(req.amount_before) : '', // task 370
      amount_after: req.amount_after != null ? String(req.amount_after) : '', // task 370
      ...Object.fromEntries(NEW_AMOUNT_FIELDS.map(f => [f, req[f] != null ? String(req[f]) : ''])),
      material_type: req.material_type || '', // task 370
      ds_type: req.ds_type || '',
      contract_id: req.contract_id || '',
      amendment_id: req.amendment_id || '',
      division: req.division || '',
    })
    // Уже выбранные договор и ДС сами не меняются; пустые — подставятся при правке контрагента, объекта, № ДС.
    setLinkTouched({ contract: !!req.contract_id, amendment: !!req.amendment_id })
    setCpSearch(req.counterparties?.name || '')
    setCpDropdownOpen(false)
    setShowModal(true)
  }

  // Путь в буфер — для тех, у кого нет помощника «Открыть папку» (FolderOpen.jsx): сам браузер на file:// и UNC
  // со страницы по https не переходит, путь вставляют в адресную строку проводника.
  const handleCopyFolderPath = async (reqId, path) => {
    const ok = await copyToClipboard(path)
    if (!ok) { alert('Не удалось скопировать путь. Выделите его и скопируйте вручную.'); return }
    setCopiedPathId(reqId)
    setTimeout(() => setCopiedPathId(prev => (prev === reqId ? null : prev)), 2000)
  }

  const handleSelectCp = (cp) => {
    updateForm({ counterparty_id: cp.id })
    setCpSearch(cp.name || '')
    setCpDropdownOpen(false)
  }

  // Поиск контрагента: сначала совпадения С НАЧАЛА названия/ИНН, потом любые вхождения —
  // при 1000+ контрагентах это выводит нужного наверх (набрал «форт» → «Фортекс» первым).
  const formerNames = useFormerNames(counterparties.length > 0)
  const cpMatches = useMemo(() => {
    const q = cpSearch.trim().toLowerCase()
    if (!q) return counterparties
    const starts = []
    const contains = []
    for (const cp of counterparties) {
      const name = (cp.name || '').toLowerCase()
      const inn = (cp.inn || '').toLowerCase()
      if (name.startsWith(q) || inn.startsWith(q)) starts.push(cp)
      else if (name.includes(q) || counterpartyFits(cp, q, formerNames)) contains.push(cp)
    }
    return [...starts, ...contains]
  }, [counterparties, cpSearch, formerNames])

  const cpVisible = cpMatches.slice(0, CP_SEARCH_LIMIT)
  const chosenCp = formData.counterparty_id ? counterparties.find(cp => cp.id === formData.counterparty_id) : null

  // При изменении запроса подсветку возвращаем на первый пункт.
  useEffect(() => { setCpHighlight(0) }, [cpSearch])

  // ── История изменений ──────────────────────────────────────────────────────
  // Универсальная запись в аудит-лог (по образцу logContractEvent). Ошибки глотаем:
  // сбой логирования не должен ломать саму правку заявки.
  const logDcEvent = async (dcRequestId, eventType, payload = {}) => {
    if (!dcRequestId || !eventType) return
    try {
      await db.from('dc_request_audit_log').insert([{
        dc_request_id: dcRequestId,
        event_type: eventType,
        field_name: payload.fieldName || null,
        old_value: payload.oldValue ?? null,
        new_value: payload.newValue ?? null,
        description: payload.description || null,
        changed_by_role: localStorage.getItem('userRole') || null,
        changed_by_name: userProfile?.full_name || null,
      }])
    } catch (err) {
      console.error('Ошибка записи истории заявки:', err.message)
    }
  }

  // Человекочитаемое значение поля: id → имя, суммы/даты/словари → как в интерфейсе.
  const auditValueText = useCallback((field, value) => {
    if (value === null || value === undefined || value === '') return '—'
    switch (field) {
      case 'object_id':
        return objects.find(o => o.id === value)?.name || String(value)
      case 'counterparty_id':
        return counterparties.find(c => c.id === value)?.name || String(value)
      case 'responsible_contact_id':
        return contacts.find(c => c.id === value)?.full_name || String(value)
      case 'status':
        return STATUS_LABEL[value] || String(value)
      case 'material_type':
        return MATERIAL_LABEL[value] || String(value)
      case 'check_status':
        return CHECK_STATUS_LABEL[value] || String(value)
      case 'ds_type':
        return DS_TYPE_LABEL[value] || String(value)
      case 'contract_id':
      case 'amendment_id': {
        const doc = contractsById.get(value)
        if (!doc) return 'документ реестра договоров'
        return field === 'amendment_id' ? amendmentLabel(doc) : contractLabel(doc)
      }
      case 'division':
        return VOR_DIVISION_LABEL[value] || String(value)
      case 'submission_check':
        return SUBMISSION_LABEL[value] || String(value)
      case 'expected_approval_date':
        return formatShortDate(value) || String(value)
      case 'amount_before':
      case 'amount_after':
      case 'amount_contractor':
      case 'vor_amount_before':
      case 'vor_amount_after':
        return `${formatAmount(Number(value))} ₽`
      default:
        return String(value)
    }
  }, [objects, counterparties, contacts, contractsById])

  // Открыть историю заявки (модалка, только чтение).
  const openHistory = async (req) => {
    setHistoryFor(req)
    setHistoryLoading(true)
    setHistoryRows([])
    try {
      const { data, error } = await db
        .from('dc_request_audit_log')
        .select('*')
        .eq('dc_request_id', req.id)
        .order('changed_at', { ascending: false })
      if (error) throw error
      setHistoryRows(data || [])
    } catch (err) {
      console.error('Ошибка загрузки истории заявки:', err.message)
    } finally {
      setHistoryLoading(false)
    }
  }

  // Одна запись «Поле: было → стало».
  const logFieldChange = (id, field, oldValue, newValue) => logDcEvent(id, 'field_updated', {
    fieldName: field,
    oldValue: oldValue ?? null,
    newValue: newValue ?? null,
    description: `${AUDIT_FIELD_LABEL[field] || field}: ${auditValueText(field, oldValue)} → ${auditValueText(field, newValue)}`,
  })

  const handleSubmit = async (e) => {
    e.preventDefault()
    // Защита от двойной отправки: между кликом и закрытием модалки успевает
    // пройти несколько запросов, и второй клик создавал дубль заявки.
    // Флаг снимаем в finally — иначе после ошибки форма осталась бы заблокирована.
    if (savingRef.current) return
    // Пикер объекта — кастомный (не native required), поэтому проверяем вручную.
    if (!formData.object_id) { alert('Выберите объект'); return }
    // Ответственный (миграция 20270313): в запись — только если его сменили; прежний контакт не трогаем, пока не переназначат.
    let responsibleFields = { responsible_contact_id: formData.responsible_contact_id || null }
    if (respUserEnabled) {
      const chosen = formData.responsible_user_id || ''
      const unchanged = chosen === (editing ? responsibleValue(editing) : '') || chosen.startsWith(LEGACY_RESPONSIBLE_PREFIX)
      responsibleFields = unchanged ? {} : responsiblePatch(chosen)
      if (!responsibleFields) { alert('Выберите ответственного из списка.'); return }
    }
    savingRef.current = true
    setSaving(true)
    try {
      const payload = {
        object_id: formData.object_id || null,
        counterparty_id: formData.counterparty_id || null,
        ds_number: formData.ds_number.trim() || null,
        works_description: formData.works_description.trim() || null,
        ...responsibleFields,
        folder_path: formData.folder_path.trim() || null,
        expected_approval_date: formData.expected_approval_date || null, // task 365
        amount_before: parseAmount(formData.amount_before), // task 370
        amount_after: parseAmount(formData.amount_after), // task 370
        // Без колонок 20270104 их в записи нет: PostgREST отказал бы всей правке.
        ...(amountColumns ? Object.fromEntries(NEW_AMOUNT_FIELDS.map(f => [f, parseAmount(formData[f])])) : {}),
        material_type: formData.material_type || null, // task 370
        ds_type: formData.ds_type || null,
        // Колонки договора и подразделения — только если они уже есть в базе (миграция 20261109).
        ...(linkEnabled ? {
          contract_id: formData.contract_id || null,
          amendment_id: (formData.contract_id && formData.amendment_id) || null,
          division: formData.division || null,
        } : {}),
        updated_at: new Date().toISOString(),
      }
      if (editing) {
        // Статус в payload не кладём: им управляет только чип в таблице. Иначе
        // форма, открытая до смены статуса, вернула бы прежнее значение.
        const { error } = await write(db.from('dc_requests').update(payload).eq('id', editing.id))
        if (error) throw error
        // История: по одной записи на каждое реально изменившееся поле («было → стало»).
        // Пишем параллельно: последовательные await по каждому полю давали столько
        // же обращений к серверу, сколько правок, и модалка заметно подвисала.
        const auditWrites = []
        for (const field of Object.keys(AUDIT_FIELD_LABEL)) {
          // Поля, которых нет в payload (статус), форма не меняет — иначе
          // сравнение с undefined давало бы ложную запись «стало —».
          if (!(field in payload)) continue
          const before = editing[field] ?? null
          const after = payload[field] ?? null
          if (before === after) continue
          // Ответственный-пользователь — одной записью с ФИО; контакт, который меняется вместе с ним, — без своей записи.
          if (field === 'responsible_contact_id' && 'responsible_user_id' in payload) continue
          if (field === 'responsible_user_id') {
            auditWrites.push(logFieldChange(editing.id, field, dcResponsibleOf(editing).name || null, payload.responsible_name ?? null))
            continue
          }
          if (field === 'status') {
            auditWrites.push(logDcEvent(editing.id, 'status_changed', {
              fieldName: 'status',
              oldValue: before,
              newValue: after,
              description: `Статус: ${auditValueText('status', before)} → ${auditValueText('status', after)}`,
            }))
          } else {
            auditWrites.push(logFieldChange(editing.id, field, before, after))
          }
        }
        await Promise.all(auditWrites)
      } else {
        // .select('id') нужен, чтобы записать в историю событие создания.
        const { data, error } = await write(db.from('dc_requests').insert([{
          ...payload,
          // Новая заявка всегда идёт на сверку с договором — выбора нет.
          status: 'contract_check',
          created_by_name: userProfile?.full_name || null,
        }]).select('id').single())
        if (error) throw error
        await logDcEvent(data?.id, 'created', {
          description: `Заявка создана${payload.ds_number ? ` (№ ДС ${payload.ds_number})` : ''}`,
        })
      }
      setShowModal(false)
      setEditing(null)
      setFormData(EMPTY_FORM)
      fetchRequests()
    } catch (err) {
      alert('Ошибка сохранения: ' + (err.message || err))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // task 365: быстрое сохранение ориентировочного срока согласования из inline-popover.
  const handleQuickSaveDeadline = async (id, newDate) => {
    const next = newDate || null
    const prev = requests.find(r => r.id === id)?.expected_approval_date ?? null
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ expected_approval_date: next, updated_at: new Date().toISOString() })
        .eq('id', id))
      if (error) throw error
      if (prev !== next) await logFieldChange(id, 'expected_approval_date', prev, next)
      setDeadlinePopover(null)
      fetchRequests()
    } catch (err) {
      alert('Ошибка сохранения срока: ' + (err.message || err))
    }
  }

  // task 366: открыть popover, привязав его к BCR-кнопки-триггера.
  const openDeadlinePopover = (id, e) => {
    setDeadlinePopover({ id, rect: e.currentTarget.getBoundingClientRect() })
  }

  const verdictRef = useRef(null)
  verdictRef.current = verdictModal
  // Записи открытого окна без ответа сервера или с ошибкой ({ checkedAt, log, verdict, notes }): по checked_at своя запись узнаётся
  // в перечитанной строке. Новое окно заводит новый список.
  const attemptsRef = useRef([])
  const savedResult = row => ({ check_status: row.check_status ?? null, check_result_notes: row.check_result_notes ?? null, checked_at: row.checked_at ?? null })
  // Открыть окно результата: на просмотр/правку или как обязательный шаг перед
  // сменой статуса (nextStatus). board — перенос на доске: { seen, drop }. Значения на открытии — условие записи.
  const openVerdictModal = (req, nextStatus = null, board = null) => {
    attemptsRef.current = []
    setVerdictModal({
      board,
      seen: { status: board ? board.seen : req.status ?? null, check_status: req.check_status ?? null, checked_at: req.checked_at ?? null },
      // Сохранённый результат на открытии: другой после конфликта — показывается над кнопками.
      opened: savedResult(req),
      requestId: req.id,
      nextStatus,
      verdict: hasVerdict(req) ? req.check_status : '',
      notes: req.check_result_notes || '',
    })
  }

  // Не записалось не из-за самого заключения: сначала перечитываем. В строке наша запись (по любой из попыток) — это обычное
  // сохранение; набранное после неё остаётся в окне. Иначе прежние значения берутся из свежей строки, и повторное сохранение
  // уже осознанное. Заявку увели со сверки или удалили — перевода этапа нет. Строки нет совсем — окно закрывает эффект ниже.
  const keepVerdict = async (id, message) => {
    const attempts = attemptsRef.current
    let answered = false
    let told = false
    let timer
    // Перечитывание молчит так же, как запись: сообщаем и отпускаем кнопки окна, поздний ответ всё равно применится.
    const limit = new Promise((resolve) => {
      timer = setTimeout(() => {
        if (!answered) {
          told = true
          alert(message)
        }
        resolve()
      }, WRITE_TIMEOUT_MS)
    })
    // Сбой или чужое чтение оставляют в списке прежнюю строку: «строки нет» говорит только применённое чтение.
    const reread = fetchRequests().then(async () => {
      answered = true
      clearTimeout(timer)
      const row = requestsRef.current.find(r => r.id === id)
      if (!row) return
      // Время сравниваем как момент: сервер отдаёт его своим написанием; исход и заключение — чтобы чужая запись в ту же
      // миллисекунду не сошла за свою. Узнанная попытка уходит из списка — «История» один раз.
      const at = attempts.findIndex(a => Date.parse(row.checked_at) === Date.parse(a.checkedAt)
        && row.check_status === a.verdict && (row.check_result_notes ?? null) === a.notes)
      const own = at < 0 ? null : attempts.splice(at, 1)[0]
      if (own) await own.log()
      const shown = verdictRef.current
      // Окно закрыто или открыто заново: показывать нечего.
      if (attemptsRef.current !== attempts || shown?.requestId !== id) return
      const edited = !!own && (shown.verdict !== own.verdict || (shown.notes.trim() || null) !== own.notes)
      if (own && !edited) {
        setVerdictModal(null)
        return
      }
      if (edited) {
        alert(row.deleted_at
          ? 'Прежняя редакция заключения сохранена, а правки после неё — нет: заявку удалили. Они остались в окне — их можно скопировать.'
          : 'Прежняя редакция заключения сохранена, а правки после неё — нет. Они остались в окне: проверьте и сохраните ещё раз.')
      } else if (row.deleted_at) alert('Заявку удалили: результат проверки не записан. Ваше заключение осталось в окне — его можно скопировать.')
      else if (!told) alert(message)
      setVerdictModal((prev) => {
        if (prev?.requestId !== id) return prev
        const gone = prev.nextStatus && (row.status !== 'contract_check' || !!row.deleted_at)
        return {
          ...prev,
          conflict: true,
          ...(own ? { opened: savedResult(row) } : {}),
          seen: { status: row.status ?? null, check_status: row.check_status ?? null, checked_at: row.checked_at ?? null },
          ...(gone ? { nextStatus: null, board: null } : {}),
        }
      })
    })
    await Promise.race([reread, limit])
  }
  // Заявки нет в перечитанном списке (удалили насовсем, ушла из своих объектов): показывать окну нечего.
  const verdictShown = !!verdictModal && requests.some(r => r.id === verdictModal.requestId)
  useEffect(() => {
    if (!verdictModal || verdictShown) return
    setVerdictModal(null)
    alert('Заявка больше не доступна: окно результата проверки закрыто.')
  }, [verdictModal, verdictShown])

  // Сохранение результата проверки. Исход обязателен: без него запись не имеет
  // смысла, а заявка не должна уходить со стадии сверки.
  const handleSaveVerdict = async () => {
    if (!verdictModal) return
    const req = requests.find(r => r.id === verdictModal.requestId)
    if (!req) { setVerdictModal(null); return }
    if (!verdictModal.verdict) {
      alert('Укажите исход проверки.')
      return
    }
    const notes = verdictModal.notes.trim() || null
    const prevVerdict = hasVerdict(req) ? req.check_status : 'not_checked'
    const prevNotes = req.check_result_notes ?? null
    const { nextStatus, board, seen } = verdictModal
    const checkedAt = new Date().toISOString()
    const patch = {
      check_status: verdictModal.verdict,
      check_result_notes: notes,
      checked_by_name: userProfile?.full_name || null,
      checked_at: checkedAt,
      updated_at: checkedAt,
    }
    const log = async () => {
      if (prevVerdict !== patch.check_status) {
        await logFieldChange(req.id, 'check_status', prevVerdict, patch.check_status)
      }
      if ((prevNotes || '') !== (notes || '')) {
        await logFieldChange(req.id, 'check_result_notes', prevNotes, notes)
      }
      if (nextStatus && nextStatus !== seen.status) {
        await logDcEvent(req.id, 'status_changed', {
          fieldName: 'status',
          oldValue: seen.status,
          newValue: nextStatus,
          description: `Статус: ${auditValueText('status', seen.status)} → ${auditValueText('status', nextStatus)}`,
        })
      }
    }
    const attempts = attemptsRef.current
    const attempt = { checkedAt, log, verdict: patch.check_status, notes }
    const save = async (done) => {
      setVerdictSaving(true)
      try {
        const send = board ? boardWrite : write
        // Место броска — по строкам на момент сохранения: соседки в колонке уже нет — не посылается.
        const place = board ? placeForDrop('stage', req, board.drop) : NO_PLACE
        await writeShifts('stage', place.shifts)
        const full = {
          ...patch,
          ...(place.value == null ? {} : { board_order_stage: place.value }),
          ...(nextStatus ? { status: nextStatus } : {}),
        }
        const ordered = !!nextStatus && hasOrderColumns(requestsRef.current)
        attempts.push(attempt)
        const { data, error } = await send(wherePrevious(db.from('dc_requests').update(full).eq('id', req.id), {
          check_status: seen.check_status, checked_at: seen.checked_at, ...(nextStatus ? { status: seen.status } : {}), deleted_at: null,
        }).select(ordered ? 'id, board_order_stage' : 'id'))
        if (error) throw error
        // Сервер ответил — узнавать по этой записи нечего. Ошибка её оставляет: не применённая свой checked_at в строку не поставит.
        const at = attempts.indexOf(attempt)
        if (at >= 0) attempts.splice(at, 1)
        if (!data?.length) {
          done()
          await keepVerdict(req.id, 'Заявку уже изменил другой сотрудник, данные обновлены. Ваше заключение осталось в окне: проверьте и сохраните ещё раз.')
          return
        }
        patchRow(req.id, {
          ...patch,
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(ordered ? { board_order_stage: data[0].board_order_stage ?? null } : {}),
        })
        done()
        await log()
        setVerdictModal(null)
      } catch (err) {
        done()
        if (err?.timeout) {
          await keepVerdict(req.id, 'Сервер не ответил. Ваше заключение осталось в окне: проверьте заявку и сохраните ещё раз.')
          return
        }
        // PGRST204 / «column … in the schema cache» — в базе нет колонок результата
        // проверки (миграция 20260912), 23514 — ограничение статусов без этапа
        // «Итог проверки» (миграция 20260907). Говорим, что применить, а не сырой текст.
        const msg = String(err?.message || err)
        if (err?.code === 'PGRST204' || /check_result_notes|checked_by_name|checked_at/.test(msg)) {
          alert('Не удалось сохранить результат проверки: в базе не применена миграция 20260912_dc_request_check_verdict. Обратитесь к администратору.')
        } else if (err?.code === '23514' && /status/.test(msg)) {
          alert('Не удалось перевести заявку на этап: в базе не применена миграция 20260907_dc_request_check_result. Обратитесь к администратору.')
        } else {
          alert('Ошибка сохранения результата проверки: ' + msg)
        }
      } finally {
        setVerdictSaving(false)
      }
    }
    if (!board) await save(() => {})
    else await runMove(layerFor('stage', req.id, nextStatus, board.drop, true), save)
  }

  // ── Доска: перенос ──
  const orderEnabled = hasOrderColumns(requests)
  // Один перенос за раз: пока он пишется, новый не начинается. requests — только сохранённое; незаконченный перенос — слой показа
  // { id, key, patch } поверх строк доски, откат — снять слой.
  const [moving, setMoving] = useState(null)
  const movingRef = useRef(null)
  const runMove = async (layer, save) => {
    if (movingRef.current) return
    movingRef.current = layer
    setMoving(layer)
    const done = () => {
      if (movingRef.current !== layer) return
      movingRef.current = null
      setMoving(null)
    }
    try { await save(done) } finally { done() }
  }
  // Куда показать карточку до ответа: в колонке column на месте броска, без места (drop нет) — наверху.
  const layerFor = (key, id, column, drop, moved) => {
    const target = BOARD_SETS[key]
    const rows = requestsRef.current.filter(r => !r.deleted_at && r.id !== id && target.valueOf(r) === column)
    return {
      id,
      key,
      patch: {
        ...(moved ? { [target.field]: column } : {}),
        ...(hasOrderColumns(requestsRef.current) ? { [target.order]: shownPlace(target, rows, drop ? drop.beforeId : undefined) } : {}),
      },
    }
  }
  // Записи переноса — с пределом ожидания на каждую.
  const boardWrite = (query) => edits.run(() => writeWithin(query))
  const patchRow = (id, patch) => setRequests(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)))
  const changedByOther = () => {
    alert('Заявку уже изменил другой сотрудник, данные обновлены')
    fetchRequests()
  }
  const noAnswer = () => {
    alert('Сервер не ответил, проверьте заявку')
    fetchRequests()
  }
  // Место броска drop = { column, beforeId } по сохранённым строкам; drop нет — места не посылать, наверх поставит база.
  const placeForDrop = (key, req, drop) => {
    if (!drop) return NO_PLACE
    const target = BOARD_SETS[key]
    const rows = requestsRef.current.filter(r => !r.deleted_at && r.id !== req.id && target.valueOf(r) === drop.column)
    const place = placeFor(target, rows, drop.beforeId, requestsRef.current.find(r => r.id === req.id))
    // Статус соседа — каким он был при расчёте: пока пишутся сдвиги, его могли сменить, и место в новой колонке уже поставила база.
    const seenOf = id => rows.find(r => r.id === id)[target.field] ?? null
    return { value: place.value, shifts: place.shifts.map(shift => ({ ...shift, seen: seenOf(shift.id) })) }
  }
  // Соседей раздвигаем первыми, сверху вниз; каждого — пока он всё ещё в этой колонке (ушёл — не ошибка).
  const writeShifts = async (key, shifts) => {
    const target = BOARD_SETS[key]
    for (const shift of shifts) {
      const { data, error } = await boardWrite(wherePrevious(
        db.from('dc_requests').update({ [target.order]: shift.value }).eq('id', shift.id),
        { [target.field]: shift.seen, deleted_at: null },
      ).select('id'))
      if (error) throw error
      // Пока ответ шёл, соседа могли увести из окна: в новой колонке у него своё место.
      const row = requestsRef.current.find(r => r.id === shift.id)
      if (data?.length && row && (row[target.field] ?? null) === shift.seen) patchRow(shift.id, { [target.order]: shift.value })
    }
  }
  // Перенос внутри колонки: пишется только место, пока заявка всё ещё в этой колонке.
  const movePlace = async (key, id, seen, drop, done) => {
    const target = BOARD_SETS[key]
    try {
      const place = placeForDrop(key, { id }, drop)
      if (place.value == null) return
      await writeShifts(key, place.shifts)
      const { data, error } = await boardWrite(wherePrevious(
        db.from('dc_requests').update({ [target.order]: place.value }).eq('id', id),
        { [target.field]: seen, deleted_at: null },
      ).select('id'))
      if (error) throw error
      if (!data?.length) { done(); changedByOther(); return }
      patchRow(id, { [target.order]: place.value })
    } catch (err) {
      done()
      if (err?.timeout) noAnswer()
      else alert('Не удалось переместить заявку: ' + (err?.message || err))
    }
  }
  // beforeId: перед какой карточкой бросили (null — в конец), undefined — без места (меню, колонка по дате или сроку).
  // seen — статус, который человек видел в начале переноса.
  const moveOnBoard = (shown, column, beforeId, seen) => {
    if (movingRef.current) return
    const key = setKey
    const target = BOARD_SETS[key]
    const id = shown.id
    if (!requestsRef.current.some(r => r.id === id)) return
    // Смена этого же статуса из окна или реестра ещё не получила ответа.
    if (pendingRef.current.has(`${key}:${id}`)) {
      alert('Предыдущая смена статуса ещё сохраняется')
      return
    }
    const drop = beforeId !== undefined && canPlaceIn(key, who) ? { column, beforeId } : null
    const moved = target.valueOf({ [target.field]: seen }) !== column
    if (!moved && !drop) return
    runMove(layerFor(key, id, column, drop, moved), (done) => {
      if (!moved) return movePlace(key, id, seen, drop, done)
      const move = { seen, drop, done }
      if (key === 'stage') return handleStatusChange(id, column, move)
      if (key === 'sto') return handleSaveStoStatus(id, column, move)
      return handleSaveSubmission(id, 'submission_check', column, move)
    })
  }

  // ── Смена статуса ──
  // Пока ответа нет, выключен только этот же выбор этой же заявки. holdStatus → снять отметку, null — запись уже идёт.
  const pendingRef = useRef(new Set())
  const [pendingStatus, setPendingStatus] = useState(() => new Set())
  const holdStatus = (key, id) => {
    const mark = `${key}:${id}`
    if (pendingRef.current.has(mark)) return null
    pendingRef.current.add(mark)
    setPendingStatus(new Set(pendingRef.current))
    // Второй вызов (finally после записи в «Историю») не снимает отметку следующей смены того же поля.
    let held = true
    return () => {
      if (!held) return
      held = false
      pendingRef.current.delete(mark)
      setPendingStatus(new Set(pendingRef.current))
    }
  }
  const statusBusy = (key, id) => pendingStatus.has(`${key}:${id}`) || (moving?.id === id && moving.key === key)

  // move — перенос на доске: { seen, drop, done }; без него (реестр, окно) посылается один статус.
  const handleStatusChange = async (id, newStatus, move = null) => {
    const req = requestsRef.current.find(r => r.id === id)
    if (!req) return
    // Проверка не только на кнопке: попап мог остаться открытым с момента, когда
    // статус был другим, да и вызвать обработчик можно не только кликом.
    if (req.status === 'contract_check' && !canLeaveContractCheck) {
      alert('Сменить статус «Проверка по договору» может только юрист ОСП, администратор или суперпользователь.')
      return
    }
    // Уйти со сверки можно только с зафиксированным исходом — иначе по заявке
    // навсегда останется непонятно, чем проверка закончилась. Вместо отказа
    // сразу открываем окно результата и двигаем статус после сохранения.
    if (req.status === 'contract_check' && newStatus !== 'contract_check' && !hasVerdict(req)) {
      openVerdictModal(req, newStatus, move && { seen: move.seen, drop: move.drop })
      return
    }
    const oldStatus = move ? move.seen : req.status ?? null
    const release = holdStatus('stage', id)
    if (!release) return
    try {
      const place = move ? placeForDrop('stage', req, move.drop) : NO_PLACE
      await writeShifts('stage', place.shifts)
      const ordered = hasOrderColumns(requestsRef.current)
      const { data, error } = await (move ? boardWrite : write)(wherePrevious(db
        .from('dc_requests')
        .update({ ...(place.value == null ? {} : { board_order_stage: place.value }), status: newStatus, updated_at: new Date().toISOString() })
        .eq('id', id), { status: oldStatus, deleted_at: null })
        .select(ordered ? 'id, board_order_stage' : 'id'))
      if (error) throw error
      if (!data?.length) { move?.done(); changedByOther(); return }
      patchRow(id, { status: newStatus, ...(ordered ? { board_order_stage: data[0].board_order_stage ?? null } : {}) })
      release()
      move?.done()
      if (oldStatus !== newStatus) {
        await logDcEvent(id, 'status_changed', {
          fieldName: 'status',
          oldValue: oldStatus,
          newValue: newStatus,
          description: `Статус: ${auditValueText('status', oldStatus)} → ${auditValueText('status', newStatus)}`,
        })
      }
    } catch (err) {
      move?.done()
      if (err?.timeout) noAnswer()
      else alert('Ошибка смены статуса: ' + (err.message || err))
    } finally {
      release()
    }
  }

  // task 370: инлайн-сохранение суммы прямо из блока сумм. field — колонка суммы (AMOUNT_LABEL: «Было ПСДЦ»,
  // «ДС подрядчика», «Согласовано ДС ОСП», «Было ВОР подрядчик», «Стало ВОР ОСП»). Пустая строка → null.
  const handleSaveAmount = async (id, field, rawValue) => {
    const num = parseAmount(rawValue)
    const current = requests.find(r => r.id === id)
    if (current && (current[field] ?? null) === num) return // без изменений
    const prevValue = current?.[field] ?? null
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ [field]: num, updated_at: new Date().toISOString() })
        .eq('id', id))
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === id ? { ...r, [field]: num } : r))
      await logFieldChange(id, field, prevValue, num)
    } catch (err) {
      alert('Ошибка сохранения суммы: ' + (err.message || err))
    }
  }

  // Договор заявки из таблицы. ДС другого договора снимается; ДС нового договора с тем же номером, что «№ ДС»,
  // подставляется само. В историю — обе правки.
  const handleSaveContract = async (req, contractId) => {
    const next = contractId || null
    if ((req.contract_id ?? null) === next) return
    const amendments = amendmentsOf(contracts, next)
    const keep = req.amendment_id && amendments.some(a => a.id === req.amendment_id) ? req.amendment_id : null
    const nextAmendment = keep || matchAmendment(req.ds_number, amendments)?.id || null
    const patch = { contract_id: next, amendment_id: nextAmendment, updated_at: new Date().toISOString() }
    try {
      const { error } = await write(db.from('dc_requests').update(patch).eq('id', req.id))
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === req.id ? { ...r, ...patch } : r))
      await logFieldChange(req.id, 'contract_id', req.contract_id ?? null, next)
      if ((req.amendment_id ?? null) !== nextAmendment) await logFieldChange(req.id, 'amendment_id', req.amendment_id ?? null, nextAmendment)
    } catch (err) {
      alert(dcLinkSaveError(err, 'договор'))
    }
  }

  const handleSaveAmendment = async (req, amendmentId) => {
    const next = amendmentId || null
    if ((req.amendment_id ?? null) === next) return
    try {
      const { error } = await write(db.from('dc_requests')
        .update({ amendment_id: next, updated_at: new Date().toISOString() })
        .eq('id', req.id))
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === req.id ? { ...r, amendment_id: next } : r))
      await logFieldChange(req.id, 'amendment_id', req.amendment_id ?? null, next)
    } catch (err) {
      alert(dcLinkSaveError(err, 'ДС'))
    }
  }

  const handleSaveDivision = async (req, value) => {
    const next = value || null
    if ((req.division ?? null) === next) return
    try {
      const { error } = await write(db.from('dc_requests')
        .update({ division: next, updated_at: new Date().toISOString() })
        .eq('id', req.id))
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === req.id ? { ...r, division: next } : r))
      await logFieldChange(req.id, 'division', req.division ?? null, next)
    } catch (err) {
      alert(dcLinkSaveError(err, 'подразделение'))
    }
  }

  // «Статус ОКС» и «Комментарий» — прямо из таблицы (миграция 20261108), только «Отдел по удорожанию». Кто и когда
  // сменил статус, ставит база (триггер), поэтому строку берём из ответа, а не подставляем имя со страницы.
  // Сменил статус — он же ответственный: с миграцией 20261118 его ставит база, без неё (но с колонками 20261117) —
  // страница, тем же id и ФИО, что в справочнике сотрудников.
  const handleSaveSubmission = async (id, field, rawValue, move = null) => {
    const req = requestsRef.current.find(r => r.id === id)
    if (!req) return
    const isCheck = field === 'submission_check'
    const next = isCheck ? (rawValue || SUBMISSION_DEFAULT) : (rawValue.trim() || null)
    const seen = move ? move.seen : req.submission_check ?? null
    const prevValue = isCheck ? submissionOf({ submission_check: seen }) : (req.submission_comment ?? null)
    if (prevValue === next) return
    const withResp = isCheck && subRespEnabled
    const meId = user?.id || null
    const resp = withResp && meId ? {
      submission_resp_user_id: meId,
      submission_resp_name: costIncreaseStaff.find(e => e.user_id === meId)?.display_name
        || userProfile?.full_name?.trim() || user?.email || null,
    } : {}
    const release = isCheck ? holdStatus('oks', id) : () => {}
    if (!release) return
    try {
      const place = move ? placeForDrop('oks', req, move.drop) : NO_PLACE
      await writeShifts('oks', place.shifts)
      const ordered = isCheck && hasOrderColumns(requestsRef.current)
      const columns = `submission_check, submission_comment, submission_by_name, submission_at${withResp ? ', submission_resp_user_id, submission_resp_name' : ''}`
      let query = db
        .from('dc_requests')
        .update({ ...(place.value == null ? {} : { board_order_oks: place.value }), [field]: next, ...resp, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (isCheck) query = wherePrevious(query, { submission_check: seen, deleted_at: null })
      const selected = query.select(`id, ${columns}${ordered ? ', board_order_oks' : ''}`)
      const { data, error } = await (move ? boardWrite : write)(isCheck ? selected : selected.single())
      if (error) throw error
      const saved = isCheck ? data?.[0] : data
      if (!saved) { move?.done(); changedByOther(); return }
      // В строку — только своё: запоздавший ответ не стирает более новую правку соседнего поля.
      patchRow(id, isCheck ? {
        submission_check: saved.submission_check,
        submission_by_name: saved.submission_by_name,
        submission_at: saved.submission_at,
        ...(withResp ? { submission_resp_user_id: saved.submission_resp_user_id, submission_resp_name: saved.submission_resp_name } : {}),
        ...(ordered ? { board_order_oks: saved.board_order_oks ?? null } : {}),
      } : { submission_comment: saved.submission_comment })
      release()
      move?.done()
      await logFieldChange(id, field, prevValue, next)
      if (withResp && (saved.submission_resp_user_id || null) !== (req.submission_resp_user_id || null)) {
        await logFieldChange(id, 'submission_resp_user_id', req.submission_resp_name || null, saved.submission_resp_name || null)
      }
    } catch (err) {
      move?.done()
      if (err?.timeout) { noAnswer(); return }
      // PGRST204 / 42703 — колонок проверки в базе ещё нет; 42501 — не «Отдел по удорожанию» (миграция 20261118).
      alert((err?.code === 'PGRST204' || err?.code === '42703')
        ? 'Не удалось сохранить статус ОКС: в базе не применена миграция 20261108_dc_request_submission_check.'
        : err?.code === '42501'
          ? 'Статус ОКС меняет только отдел по удорожанию.'
          : `Ошибка сохранения ${isCheck ? 'статуса ОКС' : 'комментария'}: ${err?.message || err}`)
    } finally {
      release()
    }
  }

  // Ответственный за статус ОКС (миграция 20261117) — только из «Отдела по удорожанию» (передать коллеге; сам он
  // ставится при смене статуса); назначает тоже только этот отдел. ФИО пишется вместе с id,
  // чтобы реестр, выгрузка и фильтр показывали его и без справочника сотрудников. В журнал — ФИО, как у тендеров.
  const handleSaveSubmissionResp = async (id, userId) => {
    const req = requests.find(r => r.id === id)
    if (!req) return
    const next = userId || null
    if ((req.submission_resp_user_id || null) === next) return
    const emp = next ? costIncreaseStaff.find(e => e.user_id === next) : null
    if (next && !emp) { alert('Выберите сотрудника отдела по удорожанию из списка.'); return }
    const patch = { submission_resp_user_id: next, submission_resp_name: emp?.display_name || null }
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id))
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === id ? { ...r, ...patch } : r))
      await logFieldChange(id, 'submission_resp_user_id', req.submission_resp_name || null, patch.submission_resp_name)
    } catch (err) {
      alert((err?.code === 'PGRST204' || err?.code === '42703')
        ? 'Не удалось назначить ответственного: в базе не применена миграция 20261117_dc_request_submission_responsible.'
        : err?.code === '42501'
          ? 'Ответственного за статус ОКС назначает только отдел по удорожанию.'
          : `Ошибка назначения ответственного за статус ОКС: ${err?.message || err}`)
    }
  }

  // «Статус СТО» и ответственный СТО (миграция 20270311) — прямо в строке.
  const stoSaveError = (err, what) => ((err?.code === 'PGRST204' || err?.code === '42703' || /sto_/.test(String(err?.message || '')))
    ? `Не удалось сохранить ${what}: в базе не применена миграция 20270311_dc_request_sto_status.`
    : (err?.code === '42501' || err?.status === 403)
      ? `Нет права менять ${what}: его меняют те, кто правит заявки, и сотрудники СТО.`
      : `Ошибка сохранения (${what}): ${err?.message || err}`)
  const handleSaveStoStatus = async (id, value, move = null) => {
    const req = requestsRef.current.find(r => r.id === id)
    if (!req) return
    const seen = move ? move.seen : req.sto_status ?? null
    const prevValue = stoStatusOf({ sto_status: seen })
    if (prevValue === value) return
    const release = holdStatus('sto', id)
    if (!release) return
    try {
      const place = move ? placeForDrop('sto', req, move.drop) : NO_PLACE
      await writeShifts('sto', place.shifts)
      const ordered = hasOrderColumns(requestsRef.current)
      const { data, error } = await (move ? boardWrite : write)(wherePrevious(db
        .from('dc_requests')
        .update({ ...(place.value == null ? {} : { board_order_sto: place.value }), sto_status: value, updated_at: new Date().toISOString() })
        .eq('id', id), { sto_status: seen, deleted_at: null })
        .select(ordered ? 'id, board_order_sto' : 'id'))
      if (error) throw error
      if (!data?.length) { move?.done(); changedByOther(); return }
      patchRow(id, { sto_status: value, ...(ordered ? { board_order_sto: data[0].board_order_sto ?? null } : {}) })
      release()
      move?.done()
      await logFieldChange(id, 'sto_status', STO_STATUS_LABEL[prevValue] || prevValue, STO_STATUS_LABEL[value] || value)
    } catch (err) {
      move?.done()
      if (err?.timeout) noAnswer()
      else alert(stoSaveError(err, 'статус СТО'))
    } finally {
      release()
    }
  }
  const handleSaveStoUser = async (id, userId) => {
    const req = requests.find(r => r.id === id)
    if (!req) return
    const next = userId || null
    if ((req.sto_user_id || null) === next) return
    const emp = next ? stoList.find(e => e.user_id === next) : null
    if (next && !emp) { alert('Выберите сотрудника сметно-технического отдела из списка.'); return }
    const patch = { sto_user_id: next, sto_name: emp?.display_name || null }
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('id')
        .single())
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === id ? { ...r, ...patch } : r))
      await logFieldChange(id, 'sto_user_id', req.sto_name || null, patch.sto_name)
    } catch (err) {
      alert(stoSaveError(err, 'ответственного СТО'))
    }
  }

  // Ответственный заявки правится прямо в строке. Тот же человек другой строкой справочника — не смена. Запись, не задевшая
  // строку (нет права, заявку удалили), — ошибка, а не молчание.
  const handleSaveResponsible = async (id, contactId) => {
    const req = requests.find(r => r.id === id)
    if (!req) return
    if (respUserEnabled) {
      await saveResponsibleUser(req, contactId)
      return
    }
    const next = contactId || null
    const prevValue = req.responsible_contact_id || null
    if ((contactRepById[prevValue] || prevValue) === next) return
    const contact = next ? dedupedContacts.find(c => c.id === next) : null
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ responsible_contact_id: next, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('id')
        .single())
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === id ? {
        ...r,
        responsible_contact_id: next,
        responsible: contact ? { id: contact.id, full_name: contact.full_name } : null,
      } : r))
      await logFieldChange(id, 'responsible_contact_id', prevValue, next)
    } catch (err) {
      alert(err?.code === 'PGRST116'
        ? 'Ответственный не изменён: заявка удалена или нет права правки.'
        : `Ошибка назначения ответственного: ${err?.message || err}`)
    }
  }

  // Ответственный — пользователь портала (миграция 20270313). userId → поля записи: пользователь, его ФИО и — чтобы прежняя
  // страница и отчёты по «Сотрудникам» не теряли человека — контакт с тем же ФИО, если он есть. «Не назначен» снимает всё.
  // null — человека нет в списке выбора.
  const responsiblePatch = (userId) => {
    if (!userId) return { responsible_user_id: null, responsible_name: null, responsible_contact_id: null }
    const emp = respStaff.find(e => e.user_id === userId)
    if (!emp) return null
    const name = cleanPersonName(emp.display_name)
    return { responsible_user_id: userId, responsible_name: name || null, responsible_contact_id: contactIdByName.get(personKey(name)) || null }
  }
  const responsibleValue = (req) => {
    const key = responsibleOf(req).key
    return key === NO_RESPONSIBLE ? '' : key
  }
  const saveResponsibleUser = async (req, value) => {
    const next = value || ''
    // Тот же человек или прежний контакт выбран снова — не смена.
    if (next === responsibleValue(req) || next.startsWith(LEGACY_RESPONSIBLE_PREFIX)) return
    const patch = responsiblePatch(next)
    if (!patch) { alert('Выберите сотрудника из списка.'); return }
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', req.id)
        .select('id')
        .single())
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === req.id ? {
        ...r,
        ...patch,
        responsible: patch.responsible_contact_id ? { id: patch.responsible_contact_id, full_name: patch.responsible_name } : null,
      } : r))
      await logFieldChange(req.id, 'responsible_user_id', dcResponsibleOf(req).name || null, patch.responsible_name)
    } catch (err) {
      alert(err?.code === 'PGRST116'
        ? 'Ответственный не изменён: заявка удалена или нет права правки.'
        : `Ошибка назначения ответственного: ${err?.message || err}`)
    }
  }

  // Путь к папке правится прямо в таблице: открывать форму заявки ради одной
  // строки неудобно, а меняют её чаще, чем остальные поля.
  const handleSaveFolderPath = async (id, value) => {
    const next = value.trim() || null
    const prevValue = requests.find(r => r.id === id)?.folder_path ?? null
    if (prevValue === next) { setPathEdit(null); return }
    setSavingPath(true)
    try {
      const { error } = await write(db
        .from('dc_requests')
        .update({ folder_path: next, updated_at: new Date().toISOString() })
        .eq('id', id))
      if (error) throw error
      setRequests(prev => prev.map(r => r.id === id ? { ...r, folder_path: next } : r))
      await logFieldChange(id, 'folder_path', prevValue, next)
      setPathEdit(null)
    } catch (err) {
      alert('Ошибка сохранения пути: ' + (err.message || err))
    } finally {
      setSavingPath(false)
    }
  }

  // Примечание (миграция 20261230). Реестр сам не перечитывается, поэтому перед записью — текущий текст из базы: то,
  // что коллега написал после открытия страницы, не стирается (mergeNote). Сравнить в условии самой записи нельзя:
  // длинный текст не помещается в адрес запроса.
  // base — текст, с которого начали правку: пока поле было открыто, реестр мог перечитаться (создали или удалили заявку), и
  // сравнение с нынешней строкой приняло бы заметку коллеги за свою и стёрло её.
  const handleSaveNote = async (id, text, base) => {
    const req = requests.find(r => r.id === id)
    if (!req) return { saved: false }
    const next = text.trim() || null
    const seen = base !== undefined ? base : req.notes ?? null
    if (next === seen) return { saved: true, text: next }
    try {
      const { data: fresh, error: readError } = await db.from('dc_requests').select('notes').eq('id', id).single()
      if (readError) throw readError
      const current = fresh.notes ?? null
      const value = mergeNote(seen, next, current)
      if (value !== current) {
        const { error } = await write(db.from('dc_requests')
          .update({ notes: value, updated_at: new Date().toISOString() })
          .eq('id', id)
          .select('id')
          .single())
        if (error) throw error
        await logFieldChange(id, 'notes', current, value)
      }
      setRequests(prev => prev.map(r => r.id === id ? { ...r, notes: value } : r))
      return { saved: true, text: value }
    } catch (err) {
      alert(err?.code === '23514'
        ? `Примечание не сохранено: длиннее ${DC_NOTE_MAX} знаков.`
        : `Ошибка сохранения примечания: ${err?.message || err}`)
      return { saved: false }
    }
  }

  const toggleNoteOpen = (id) => {
    setOpenNotes(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  // Soft-delete: заявка уходит во вкладку «Удаленные» (документы/задачи сохраняются).
  const handleDelete = async (id) => {
    if (!window.confirm('Переместить заявку в «Удаленные»?')) return
    try {
      const { error } = await write(db.from('dc_requests')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', id))
      if (error) throw error
      await logDcEvent(id, 'soft_deleted', { description: 'Заявка перемещена в «Удаленные»' })
      fetchRequests()
    } catch (err) {
      alert('Ошибка удаления: ' + (err.message || err))
    }
  }

  // Восстановление из «Удаленных» (доступно редактору).
  const handleRestore = async (id) => {
    try {
      const { error } = await write(db.from('dc_requests')
        .update({ deleted_at: null })
        .eq('id', id))
      if (error) throw error
      await logDcEvent(id, 'restored', { description: 'Заявка восстановлена из «Удаленных»' })
      fetchRequests()
    } catch (err) {
      alert('Ошибка восстановления: ' + (err.message || err))
    }
  }

  // Безвозвратное удаление — только администратор. Чистим S3-документы (нет FK-каскада).
  const handleHardDelete = async (id) => {
    if (!window.confirm('Удалить заявку безвозвратно? Все её задачи и документы также будут удалены.')) return
    try {
      // Файлы обсуждения база отдаёт на удаление только после самой заявки (сообщения уходят вместе с ней), а список читаем заранее.
      const chatFiles = await fetchTalkFiles(id)
      const docs = docsByReq.get(id) || []
      // Отправленный файл, стоящий в разделе, база тоже не отдаёт, пока есть сообщение, — его убираем после заявки.
      const kept = []
      for (const d of docs) {
        try { await deleteDocument(d) } catch { kept.push(d) }
      }
      const { error } = await write(db.from('dc_requests').delete().eq('id', id))
      if (error) throw error
      for (const d of [...kept, ...chatFiles]) {
        try { await deleteDocument(d) } catch { /* best effort */ }
      }
      fetchRequests()
      fetchAllDocs()
    } catch (err) {
      alert('Ошибка удаления: ' + (err.message || err))
    }
  }

  const toggleDocsExpanded = (requestId) => {
    setExpandedDocs(prev => {
      const next = new Set(prev)
      if (next.has(requestId)) next.delete(requestId); else next.add(requestId)
      return next
    })
  }

  // Docs upload. task 370: category ∈ 'general' | 'final' — рабочий или итоговый документ.
  const handleDocPick = (requestId, category = 'general') => {
    const input = document.createElement('input')
    input.type = 'file'
    input.style.display = 'none'
    input.onchange = (e) => {
      const file = e.target.files?.[0]
      if (file) {
        setDocUpload({ requestId, file, description: '', category })
      }
    }
    document.body.appendChild(input)
    input.click()
    setTimeout(() => input.remove(), 1000)
  }

  const handleDocUploadConfirm = async () => {
    if (!docUpload) return
    setDocUploadBusy(true)
    try {
      const newDoc = await uploadFile({
        file: docUpload.file,
        ownerType: 'dc_request',
        ownerId: docUpload.requestId,
        notes: docUpload.description.trim() || null,
        category: docUpload.category || 'general', // task 370
      })
      // Файл виден сразу: локально добавляем в docsByReq (в конец — сохраняем хронологический порядок). Список с
      // сервера, который читался в это время, устарел — fetchAllDocs его не применит.
      docsEpochRef.current += 1
      setDocsByReq(prev => {
        const next = new Map(prev)
        const arr = (next.get(docUpload.requestId) || []).filter(d => d.id !== newDoc.id)
        next.set(docUpload.requestId, [...arr, newDoc])
        return next
      })
      setExpandedDocs(prev => new Set(prev).add(docUpload.requestId))
      setDocUpload(null)
    } catch (err) {
      alert('Ошибка загрузки: ' + (err.message || err))
    } finally {
      setDocUploadBusy(false)
    }
  }

  const handleDocDownload = async (doc) => {
    try {
      await downloadS3File(doc.s3_key, doc.file_name)
    } catch (err) {
      alert('Ошибка скачивания: ' + (err.message || err))
    }
  }

  // hasMd: есть ли у файла .md — знает окно заявки; из реестра и окна итога проверки — неизвестно.
  const handleDocDelete = async (doc, hasMd) => {
    const mdNote = hasMd ? '\nВместе с ним удалится его текст .md.' : hasMd === undefined && canHaveMd(doc) ? '\nЕсли к нему приложен текст .md, он тоже удалится.' : ''
    if (!window.confirm(`Удалить файл «${doc.file_name}»?${mdNote}`)) return
    try {
      await deleteDocument(doc)
      docsEpochRef.current += 1
      setDocsByReq(prev => {
        const next = new Map(prev)
        const arr = (next.get(doc.owner_id) || []).filter(d => d.id !== doc.id)
        if (arr.length > 0) next.set(doc.owner_id, arr)
        else next.delete(doc.owner_id)
        return next
      })
    } catch (err) {
      alert('Ошибка удаления: ' + (err.message || err))
    }
  }

  // Файл — в другой раздел «Документов» окна заявки: строка сразу встаёт в новый, отказ сервера возвращает её. Файлы обсуждения в docsByReq не лежат (splitChatFiles), их список — из сообщений:
  // отправленный файл из обсуждения сюда добавляется, обратно — уходит. Файл раздела в «Из обсуждения» остаётся здесь со своей
  // категорией (DC_CHAT_MOVED_CATEGORY). posted — отправлен в переписке.
  const handleDocMove = async (reqId, doc, key, posted) => {
    const current = (docsByReq.get(reqId) || []).find(d => d.id === doc.id) || null
    const from = (current && DOC_SECTIONS.find(s => s.has(current))) || CHAT_SECTION
    const to = key === CHAT_SECTION.key ? CHAT_SECTION : DOC_SECTIONS.find(s => s.key === key)
    if (!to || from === to) return
    const category = to !== CHAT_SECTION ? key : posted ? DC_CHAT_CATEGORY : DC_CHAT_MOVED_CATEGORY
    const put = (row) => {
      docsEpochRef.current += 1
      setDocsByReq(prev => {
        const arr = prev.get(reqId) || []
        const next = !row ? arr.filter(d => d.id !== doc.id) : arr.some(d => d.id === doc.id) ? arr.map(d => (d.id === doc.id ? row : d)) : [...arr, row]
        return new Map(prev).set(reqId, next)
      })
    }
    const place = (row) => put(category === DC_CHAT_CATEGORY ? null : row)
    // Число файлов обсуждения на карточке доски: отправленный файл считается либо там, либо среди документов.
    const recount = (sign) => {
      const step = (current ? 0 : -1) + (category === DC_CHAT_CATEGORY ? 1 : 0)
      if (step) setChatFileCounts(prev => new Map(prev).set(reqId, Math.max(0, (prev.get(reqId) || 0) + sign * step)))
    }
    place({ ...(current || doc), owner_type: 'dc_request', owner_id: reqId, doc_category: category })
    recount(1)
    try {
      place(await moveDocument(doc, category)) // список, прочитанный до ответа сервера, устарел
      logDcEvent(reqId, 'file_moved', {
        fieldName: 'file', oldValue: from.key, newValue: to.key, description: `${doc.file_name}: «${from.label}» → «${to.label}»`,
      })
    } catch (err) {
      put(current)
      recount(-1)
      alert('Не удалось перенести файл: ' + (err.message || err))
    }
  }

  const handleDocChanged = (doc) => {
    docsEpochRef.current += 1
    setDocsByReq(prev => {
      const arr = prev.get(doc.owner_id)
      if (!arr) return prev
      const next = new Map(prev)
      next.set(doc.owner_id, arr.map(d => (d.id === doc.id ? { ...d, file_name: doc.file_name, notes: doc.notes } : d)))
      return next
    })
  }

  const isDeletedTab = activeTab === 'deleted'
  // Столбцы «Статус ОКС» и «Комментарий» — когда в базе есть их колонки (миграция 20261108).
  const submissionEnabled = hasSubmissionColumns(requests)
  // Ответственный за статус ОКС и фильтр по нему — когда есть и его колонки (миграция 20261117).
  const subRespEnabled = submissionEnabled && hasSubmissionRespColumns(requests)
  // Фильтры «Статуса ОКС» действуют там, где их видно: в заголовках таблицы — в реестре и, на компьютере, в «Удалённых» доски
  // (на телефоне там карточки без них). Ответственный ОКС виден ещё на доске при колонках «Статус ОКС».
  const tableFiltersShown = !isBoard || (isDeletedTab && !isPhone)
  const subRespFilterOn = subRespEnabled && filterSubResps.length > 0 && (tableFiltersShown || (!isDeletedTab && setKey === 'oks'))
  const subCheckFilterOn = submissionEnabled && filterSubChecks.length > 0 && tableFiltersShown
  // Примечание — когда есть колонка (миграция 20261230). Сотруднику, привязанному к объектам, не показывается: это
  // внутренние заметки, как примечание юриста в реестре договоров (hideNotes в ContractsPage). Пишут те, кто правит
  // раздел, и «Отдел по удорожанию»: он рассматривает заявки, а права правки раздела у него нет.
  const notesShown = hasNoteColumn(requests) && scopedObjectIds.length === 0
  const stoEnabled = hasStoColumns(requests)
  const canEditSto = (canEditDc || isStoUser) && !isDeletedTab
  const stoStaffWanted = stoEnabled && (canEditDc || isStoUser)
  // Прежний список СТО — только если настройки ответственных в базе нет (stoCandidates.missing).
  const stoLegacyWanted = stoStaffWanted && stoCandidates.missing
  useEffect(() => {
    if (!stoLegacyWanted) return
    let alive = true
    fetchStoEmployees()
      .then((list) => { if (alive) { setStoStaff(list); setStoStaffError('') } })
      .catch((err) => { if (alive) setStoStaffError(err.message) })
    return () => { alive = false }
  }, [stoLegacyWanted])
  const noteAvailable = (req) => notesShown && (((canEditDc || isCostIncreaseUser) && !req.deleted_at) || !!req.notes)
  // На компьютере: раскрытое примечание — строкой под заявкой, блоком как «Примечание по тендеру» (карандаш — правка).
  const renderNoteBlock = (req) => {
    if (!noteAvailable(req) || !openNotes.has(req.id)) return null
    return (
      <DcRequestNoteBlock
        value={req.notes}
        canEdit={(canEditDc || isCostIncreaseUser) && !req.deleted_at}
        onSave={(text, base) => handleSaveNote(req.id, text, base)}
        draft={noteDraftOf(req.id)}
        onDraft={(draft) => setNoteDraft(req.id, draft)}
      />
    )
  }
  // Телефон: прежняя полоса в карточке.
  const renderNote = (req) => {
    const canWrite = (canEditDc || isCostIncreaseUser) && !req.deleted_at
    if (!notesShown || (!canWrite && !req.notes)) return null
    return (
      <DcRequestNote
        value={req.notes}
        open={openNotes.has(req.id)}
        onToggle={() => toggleNoteOpen(req.id)}
        canEdit={canWrite}
        onSave={(text, base) => handleSaveNote(req.id, text, base)}
        draft={noteDraftOf(req.id)}
        onDraft={(draft) => setNoteDraft(req.id, draft)}
      />
    )
  }

  // Столбцы таблицы по набору колонок в базе и их ширины (свои — из браузера).
  const tableColumns = useMemo(() => DCR_COLUMNS.filter(c => (
    c.key === 'contract' ? linkEnabled
      : c.key === 'dsnum' ? !linkEnabled
        : c.key === 'sub' ? submissionEnabled
          : c.key === 'sto' ? stoEnabled
            : true
  )), [linkEnabled, submissionEnabled, stoEnabled])
  const colWidths = useColumnWidths(DCR_WIDTHS_KEY, tableColumns)
  const resizer = (key) => {
    const col = tableColumns.find(c => c.key === key)
    return col ? <ColumnResizeHandle label={col.label} {...colWidths.handle(key)} /> : null
  }

  // Фильтр по подразделению — когда колонка есть в базе; счётчики — по заявкам вкладки (без этого фильтра).
  const divisionFilterOn = linkEnabled && filterDivisions.length > 0
  const divisionCounts = (() => {
    const map = new Map()
    for (const r of requests) {
      if (isDeletedTab ? r.deleted_at == null : r.deleted_at != null) continue
      const key = r.division || NO_VOR_DIVISION
      map.set(key, (map.get(key) || 0) + 1)
    }
    return map
  })()

  // Фильтр «Ответственный за статус ОКС»: сотрудники отдела и те, кто назначен на заявки (в том числе ушедшие из
  // отдела), «Не назначен» — первым; число — заявок вкладки без этого фильтра.
  const subRespOptions = (() => {
    if (!subRespEnabled) return []
    const counts = new Map()
    const names = new Map(costIncreaseStaff.map(e => [e.user_id, e.display_name]))
    for (const r of requests) {
      if (isDeletedTab ? r.deleted_at == null : r.deleted_at != null) continue
      const key = submissionRespKey(r)
      counts.set(key, (counts.get(key) || 0) + 1)
      if (r.submission_resp_user_id && !names.has(r.submission_resp_user_id)) {
        names.set(r.submission_resp_user_id, r.submission_resp_name || 'Сотрудник удалён')
      }
    }
    const people = [...names].sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'ru'))
    return [[NO_SUBMISSION_RESP, 'Не назначен'], ...people]
      .map(([value, label]) => ({ value, label: `${label} (${counts.get(value) || 0})`, name: label }))
  })()

  // Фильтр по статусу ОКС: варианты по порядку выбора в ячейке; число — заявок вкладки без этого фильтра.
  const subCheckOptions = (() => {
    if (!submissionEnabled) return []
    const counts = new Map()
    for (const r of requests) {
      if (isDeletedTab ? r.deleted_at == null : r.deleted_at != null) continue
      const key = submissionOf(r)
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return SUBMISSION_OPTIONS.map(o => ({ value: o.value, label: `${o.label} (${counts.get(o.value) || 0})` }))
  })()

  // Инженер ОСП — по ФИО: у человека бывает несколько строк справочника (по объекту), должность хоть в одной.
  const ospEngineerNames = useMemo(() => new Set(contacts.filter(isOspEngineer).map(c => personKey(c.full_name))), [contacts])
  // Ответственный — пользователь портала (миграция 20270313): список — настройка /admin → «Ответственные»; без функции
  // (аварийный откат) — прежнее правило: «Инженер ОСП» по ФИО среди пользователей. Назначенный раньше и не входящий в список —
  // в строке своей заявки с пометкой (respOptionsFor).
  const respStaff = useMemo(() => {
    if (!respUserEnabled) return []
    if (!respCandidates.missing) return respCandidates.list
    return employees.filter(e => ospEngineerNames.has(personKey(e.display_name || e.full_name)))
  }, [respUserEnabled, respCandidates, employees, ospEngineerNames])
  // Один человек — один ключ, даже если часть заявок осталась на прежнем контакте (dcResponsibleResolver).
  const responsibleOf = useMemo(() => dcResponsibleResolver(requests, respStaff), [requests, respStaff])

  // Фильтр ответственных: «Не назначен» — первым, дальше только те, кто реально назначен хотя бы на одну заявку
  // (пользователь или прежний контакт); число — заявок вкладки без этого фильтра.
  // Сохранённый в браузере выбор, которого больше нет (до 20270313 там были id контактов), не применяется.
  const responsibleFilterOptions = useMemo(() => {
    const byKey = new Map()
    const counts = new Map()
    for (const r of requests) {
      const resp = responsibleOf(r)
      if (resp.key !== NO_RESPONSIBLE && !byKey.has(resp.key)) byKey.set(resp.key, resp.name)
      if (isDeletedTab ? r.deleted_at != null : r.deleted_at == null) counts.set(resp.key, (counts.get(resp.key) || 0) + 1)
    }
    const people = [...byKey].sort((a, b) => a[1].localeCompare(b[1], 'ru'))
    return [[NO_RESPONSIBLE, 'Не назначен'], ...people]
      .map(([value, name]) => ({ value, name, label: `${name} (${counts.get(value) || 0})` }))
  }, [requests, isDeletedTab, responsibleOf])
  const respFilterKeys = new Set(responsibleFilterOptions.map(o => o.value))
  const activeRespFilter = filterResponsibleIds.filter(k => respFilterKeys.has(k))

  // Фильтрация: таб (soft-delete) → статусы → объект → контрагент → ответственный → подразделение → ответственный
  // за статус ОКС → статус ОКС → поиск.
  // Выгрузка в Excel берёт этот же список, поэтому при нескольких выбранных
  // статусах в файл попадают заявки всех этих статусов.
  const filtered = requests
    .filter(r => isDeletedTab
      ? r.deleted_at != null
      : (r.deleted_at == null && (activeTab === 'all' || (r.status || 'in_work') === activeTab)))
    .filter(r => !isBoard || matchesDeadline(asDue(r), filterDeadline))
    .filter(r => isBoard || filterStatuses.length === 0 || filterStatuses.includes(r.status || 'in_work'))
    .filter(r => filterObjectIds.length === 0 || filterObjectIds.includes(r.object_id))
    .filter(r => filterCounterpartyIds.length === 0 || filterCounterpartyIds.includes(r.counterparty_id))
    .filter(r => activeRespFilter.length === 0 || activeRespFilter.includes(responsibleOf(r).key))
    .filter(r => !divisionFilterOn || filterDivisions.includes(r.division || NO_VOR_DIVISION))
    .filter(r => !subRespFilterOn || filterSubResps.includes(submissionRespKey(r)))
    .filter(r => !subCheckFilterOn || filterSubChecks.includes(submissionOf(r)))
    .filter(r => {
      const q = searchQuery.trim().toLowerCase()
      if (!q) return true
      return (
        matchesRequestNo(r, q) ||
        (r.objects?.name || '').toLowerCase().includes(q) ||
        (r.counterparties?.name || '').toLowerCase().includes(q) ||
        formerNameFor(formerNames, r.counterparty_id, q) != null ||
        // ИНН — от 5 цифр: короткое число — это «№» заявки или ДС.
        (/^\d{5,}$/.test(q) && (r.counterparties?.inn || '').includes(q)) ||
        (r.ds_number || '').toLowerCase().includes(q) ||
        (contractsById.get(r.contract_id)?.contract_number || '').toLowerCase().includes(q) ||
        (r.works_description || '').toLowerCase().includes(q) ||
        (notesShown && (r.notes || '').toLowerCase().includes(q))
      )
    })

  const counts = {
    all: requests.filter(r => r.deleted_at == null).length,
    contract_check: requests.filter(r => r.deleted_at == null && r.status === 'contract_check').length,
    check_result: requests.filter(r => r.deleted_at == null && r.status === 'check_result').length,
    in_work: requests.filter(r => r.deleted_at == null && (r.status || 'in_work') === 'in_work').length,
    completed: requests.filter(r => r.deleted_at == null && r.status === 'completed').length,
    deleted: requests.filter(r => r.deleted_at != null).length,
  }

  // В таблице contacts один сотрудник может встречаться несколько раз
  // (по записи на каждый объект). В UI показываем по одной строке на ФИО.
  const dedupedContacts = useMemo(() => responsibleContacts(contacts), [contacts])
  const contactRepById = useMemo(() => contactRepresentatives(contacts), [contacts])
  // Один список на все строки реестра и форму заявки. Выбрать можно только инженеров ОСП — как ответственного тендера
  // (03.12.2026: «лишних людей» в списке не было нужно); назначенный раньше другой сотрудник виден в строке по ФИО.
  const responsibleOptions = useMemo(() => [
    { value: '', label: 'Не назначен' },
    ...dedupedContacts.filter(c => ospEngineerNames.has(personKey(c.full_name))).map(c => ({ value: c.id, label: c.full_name })),
  ], [dedupedContacts, ospEngineerNames])

  const respUserOptions = useMemo(() => [
    { value: '', label: 'Не назначен' },
    ...respStaff.map(e => ({ value: e.user_id, label: cleanPersonName(e.display_name) })),
  ], [respStaff])
  const respOptionsFor = (req) => {
    const cur = responsibleOf(req)
    if (cur.key === NO_RESPONSIBLE || respStaff.some(e => e.user_id === cur.key)) return respUserOptions
    return [...respUserOptions, { value: cur.key, label: cur.name, away: true, legacy: cur.legacy }]
  }
  // Контакт «Сотрудников» по ФИО — чтобы записать его вместе с пользователем (responsiblePatch).
  const contactIdByName = useMemo(() => new Map(dedupedContacts.map(c => [personKey(c.full_name), c.id])), [dedupedContacts])


  // task 371: фильтр по контрагентам — только те, что реально фигурируют в заявках.
  // Одноимённые («ООО Мастер» с разными ИНН) — с ИНН рядом, и в списке, и в строках заявок.
  const requestCounterparties = useMemo(() => {
    const byId = new Map()
    for (const r of requests) if (r.counterparties?.id && !byId.has(r.counterparties.id)) byId.set(r.counterparties.id, r.counterparties)
    return [...byId.values()]
  }, [requests])
  const cpLabel = useMemo(
    () => counterpartyLabeler([...counterparties, ...requestCounterparties]),
    [counterparties, requestCounterparties],
  )
  const counterpartyFilterOptions = useMemo(() => requestCounterparties
    .map(cp => ({ value: cp.id, inn: cp.inn || '', label: cpLabel(cp), former: formerText(formerNames, cp.id) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ru')), [requestCounterparties, cpLabel, formerNames])

  // task 370: выгрузка текущей выборки (с учётом вкладки/фильтров/поиска) в Excel.
  const handleExportExcel = () => {
    if (filtered.length === 0) {
      alert('Нечего выгружать — список пуст.')
      return
    }
    const rows = filtered.map((req) => {
      const allDocs = docsByReq.get(req.id) || []
      const [generalCount, reportCount, finalCount] = DOC_SECTIONS.map(sec => allDocs.filter(sec.has).length)
      const tasks = req.dc_request_tasks || []
      const done = tasks.filter(t => t.is_completed).length
      return {
        '№': req.requestNo,
        'Объект': req.objects?.name || '',
        'Контрагент': req.counterparties?.name ? cpLabel(req.counterparties) : '',
        'Материал': MATERIAL_LABEL[req.material_type] || '',
        'Тип ДС': DS_TYPE_LABEL[req.ds_type] || '',
        ...(linkEnabled ? { 'Договор': req.contract_id ? contractLabel(contractsById.get(req.contract_id)) || 'не найден' : '' } : {}),
        '№ ДС': req.ds_number || '',
        ...(linkEnabled ? {
          'Занесена в ДС': req.amendment_id ? (contractsById.get(req.amendment_id) ? amendmentLabel(contractsById.get(req.amendment_id)) : 'да') : '',
          'Подразделение': VOR_DIVISION_LABEL[req.division] || '',
        } : {}),
        'Описание ДС': req.works_description || '',
        // Суммы — колонками обеих частей блока: ПСДЦ, ДС подрядчика, ДС ОСП и ВОР подрядчика / ВОР ОСП.
        ...amountExportCells(req),
        'Статус': STATUS_LABEL[req.status || 'in_work'] || '',
        'Итог проверки': hasVerdict(req) ? (CHECK_STATUS_LABEL[req.check_status] || '') : '',
        'Заключение по проверке': req.check_result_notes || '',
        'Проверил': req.checked_by_name || '',
        'Дата проверки': formatShortDate(req.checked_at),
        'Ответственный': responsibleOf(req).name,
        ...(stoEnabled ? {
          'Статус СТО': STO_STATUS_LABEL[stoStatusOf(req)] || '',
          'Ответственный СТО': req.sto_name || '',
        } : {}),
        'Срок согласования': formatShortDate(req.expected_approval_date),
        'Задачи': tasks.length ? `${done}/${tasks.length}` : '',
        'Документы': generalCount || '',
        'Отчёт по документам': reportCount || '',
        'Итоговые документы': finalCount || '',
        'Путь к папке': req.folder_path || '',
        // Статус ОКС — как в таблице, в конце (перед сведениями о создании).
        ...(submissionEnabled ? {
          'Статус ОКС': SUBMISSION_LABEL[submissionOf(req)] || '',
          ...(subRespEnabled ? { 'Ответственный за статус ОКС': req.submission_resp_name || '' } : {}),
          'Комментарий к статусу ОКС': req.submission_comment || '',
          'Статус ОКС изменил': req.submission_by_name || '',
          'Дата изменения статуса ОКС': formatShortDate(req.submission_at),
        } : {}),
        ...(notesShown ? { 'Примечание': req.notes || '' } : {}),
        'Создал': req.created_by_name || '',
        'Создано': formatShortDate(req.created_at),
      }
    })
    const ws = XLSX.utils.json_to_sheet(rows)
    // Ширины — по порядку колонок выше (№ … Создано).
    ws['!cols'] = [
      { wch: 5 }, { wch: 24 }, { wch: 24 }, { wch: 20 }, { wch: 22 },
      ...(linkEnabled ? [{ wch: 26 }] : []),
      { wch: 16 },
      ...(linkEnabled ? [{ wch: 26 }, { wch: 22 }] : []),
      { wch: 40 },
      { wch: 18 }, { wch: 18 }, { wch: 20 }, { wch: 16 }, { wch: 12 }, // ПСДЦ, ДС подрядчика, ДС ОСП, дельта к ПСДЦ
      { wch: 20 }, { wch: 18 }, { wch: 16 }, { wch: 12 }, // ВОР подрядчика, ВОР ОСП, дельта ОСП
      { wch: 22 }, { wch: 26 }, { wch: 50 }, { wch: 22 }, { wch: 14 },
      { wch: 16 }, { wch: 9 }, { wch: 11 }, { wch: 16 },
      { wch: 16 }, { wch: 16 }, { wch: 40 },
      ...(submissionEnabled ? [{ wch: 34 }, ...(subRespEnabled ? [{ wch: 26 }] : []), { wch: 40 }, { wch: 22 }, { wch: 16 }] : []),
      ...(notesShown ? [{ wch: 50 }] : []),
      { wch: 22 }, { wch: 12 },
    ]
    // Второй лист — задачи и ответы по тем же заявкам: в основной строке для
    // них только счётчик, а полный текст нужен, чтобы выгрузка была полной.
    const taskRows = []
    filtered.forEach((req) => {
      const tasks = [...(req.dc_request_tasks || [])]
        .sort((a, b) => (a.order_number ?? 0) - (b.order_number ?? 0))
      tasks.forEach((t) => {
        taskRows.push({
          '№ заявки': req.requestNo,
          'Объект': req.objects?.name || '',
          '№ ДС': req.ds_number || '',
          'Статус заявки': STATUS_LABEL[req.status || 'in_work'] || '',
          'Задача': t.task_text || '',
          'Ответ': t.response_text || '',
          'Выполнено': t.is_completed ? 'Да' : 'Нет',
          'Ответил': t.responded_by_name || '',
        })
      })
    })
    // Третий лист — файлы заявок, строка на файл, со ссылкой на портал: подписанная ссылка хранилища живёт час.
    // В ячейке Excel ссылка одна, поэтому в основном листе счётчик раздела ведёт на первый его файл здесь.
    const origin = window.location.origin
    const docRows = dcRequestDocRows(filtered, docsByReq)
    const docSheetRows = docRows.map(({ req, section, doc }) => ({
      '№ заявки': req.requestNo,
      'Объект': req.objects?.name || '',
      'Контрагент': req.counterparties?.name ? cpLabel(req.counterparties) : '',
      '№ ДС': req.ds_number || '',
      'Раздел': section.label,
      'Описание': doc.notes || '',
      'Файл': doc.file_name || '',
      'Размер': formatBytes(doc.size_bytes),
      'Загрузил': doc.uploaded_by_name || '',
      'Загружено': formatShortDate(doc.created_at),
      'Ссылка': dcRequestFileLink(doc.id, origin),
    }))
    const wsDocs = XLSX.utils.json_to_sheet(docSheetRows)
    wsDocs['!cols'] = [
      { wch: 9 }, { wch: 24 }, { wch: 24 }, { wch: 14 }, { wch: 20 }, { wch: 36 },
      { wch: 36 }, { wch: 10 }, { wch: 22 }, { wch: 12 }, { wch: 60 },
    ]
    // Строка 0 обоих листов — заголовки: строка данных i — это r = i + 1.
    const docHeader = Object.keys(docSheetRows[0] || {})
    const linkCols = ['Файл', 'Ссылка'].map(h => docHeader.indexOf(h))
    const firstDocRow = new Map()
    docRows.forEach(({ req, section }, i) => {
      const Target = docSheetRows[i]['Ссылка']
      for (const c of linkCols) wsDocs[XLSX.utils.encode_cell({ r: i + 1, c })].l = { Target, Tooltip: 'Открыть файл на портале' }
      const key = `${req.id}:${section.key}`
      if (!firstDocRow.has(key)) firstDocRow.set(key, i + 1)
    })
    const header = Object.keys(rows[0])
    filtered.forEach((req, i) => {
      for (const section of DOC_SECTIONS) {
        const r = firstDocRow.get(`${req.id}:${section.key}`)
        if (r == null) continue
        ws[XLSX.utils.encode_cell({ r: i + 1, c: header.indexOf(section.label) })].l = {
          Target: `#'Документы'!A${r + 1}`, Tooltip: 'Файлы — на листе «Документы»',
        }
      }
    })

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Заявки на ДС')
    if (taskRows.length > 0) {
      const wsTasks = XLSX.utils.json_to_sheet(taskRows)
      wsTasks['!cols'] = [{ wch: 9 }, { wch: 24 }, { wch: 14 }, { wch: 20 }, { wch: 50 }, { wch: 50 }, { wch: 10 }, { wch: 22 }]
      XLSX.utils.book_append_sheet(wb, wsTasks, 'Задачи')
    }
    if (docRows.length > 0) XLSX.utils.book_append_sheet(wb, wsDocs, 'Документы')
    const today = formatShortDate(new Date().toISOString()).replace(/\./g, '-')
    XLSX.writeFile(wb, `Заявки_на_ДС_${today}.xlsx`)
  }

  const renderFolderPath = (req) => (
    pathEdit?.id === req.id ? (
      <div className="dcr-folder-path is-edit">
        <IconFolder />
        <input
          type="text"
          className="dcr-folder-path-input"
          autoFocus
          value={pathEdit.draft}
          onChange={(e) => setPathEdit(prev => (prev?.id === req.id ? { ...prev, draft: e.target.value } : prev))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); handleSaveFolderPath(req.id, pathEdit.draft) }
            if (e.key === 'Escape') setPathEdit(null)
          }}
          placeholder="\\su10-fs\ДС\ЖК Алия\ДС-14"
          disabled={savingPath}
        />
        <button
          type="button"
          className="dcr-folder-path-btn"
          onClick={() => handleSaveFolderPath(req.id, pathEdit.draft)}
          disabled={savingPath}
        >{savingPath ? '…' : 'ОК'}</button>
        <button
          type="button"
          className="dcr-folder-path-btn is-cancel"
          onClick={() => setPathEdit(null)}
          disabled={savingPath}
        >Отмена</button>
      </div>
    ) : req.folder_path ? (
      <div className="dcr-folder-path" title={req.folder_path}>
        <IconFolder />
        {/* Нажатие на путь — папка в проводнике (помощник, FolderOpen.jsx); не путь к папке
            Windows или не Windows — только текст, путь копируют кнопкой. */}
        {folderOpenable(req.folder_path) ? (
          <span
            className="dcr-folder-path-text is-openable"
            role="button"
            tabIndex={0}
            onClick={() => openFolder(req.folder_path)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFolder(req.folder_path) }
            }}
            title={`Открыть папку в проводнике:\n${req.folder_path}`}
          >{req.folder_path}</span>
        ) : (
          <span className="dcr-folder-path-text">{req.folder_path}</span>
        )}
        <button
          type="button"
          className="dcr-folder-path-copy"
          onClick={() => handleCopyFolderPath(req.id, req.folder_path)}
          title="Скопировать путь"
          aria-label="Скопировать путь к папке"
        >
          {copiedPathId === req.id ? <IconCheck /> : <IconCopy />}
        </button>
        {canEditDc && !isDeletedTab && (
          <button
            type="button"
            className="dcr-folder-path-copy"
            onClick={() => setPathEdit({ id: req.id, draft: req.folder_path || '' })}
            title="Изменить путь"
            aria-label="Изменить путь к папке"
          ><IconPencil /></button>
        )}
      </div>
    ) : canEditDc && !isDeletedTab ? (
      <button
        type="button"
        className="dcr-folder-path-add"
        onClick={() => setPathEdit({ id: req.id, draft: '' })}
      ><IconFolder /> Указать путь к папке</button>
    ) : null
  )

  // task 370: единый рендер чипа документа — используется и в «рабочих»,
  // и в «итоговых» документах.
  const renderDocChip = (doc) => (
    <RequestDocChip
      key={doc.id}
      doc={doc}
      details={[formatBytes(doc.size_bytes), doc.uploaded_by_name].filter(Boolean).join(' · ')}
      canEdit={canEditDc}
      onPreview={setPreviewDoc}
      onDownload={handleDocDownload}
      onDelete={handleDocDelete}
      onChanged={handleDocChanged}
    />
  )

  // Строка заявки и примечание под ней (vt-part — та же запись окна строк). Больше VIRTUAL_DC_FROM заявок — в таблице
  // только видимые строки (VirtualTableBody по положению на экране): 600 заявок рисовались целиком — 67 тыс. элементов,
  // каждая буква в поиске и сброс фильтров подвисали на 0,4–0,7 с (замер на стенде 24.11.2026).
  const renderRequestRow = (req) => {
      const currentStatus = req.status || 'in_work'
      const statusOpt = STATUS_OPTIONS.find(o => o.value === currentStatus)
      const isStatusOpen = statusPopoverFor === req.id

      const docs = docsByReq.get(req.id) || []
      // task 370: рабочие vs итоговые документы.
      const generalDocs = docs.filter(DOC_SECTIONS[0].has)
      const finalDocs = docs.filter(d => d.doc_category === 'final')
      const reportDocs = docs.filter(d => d.doc_category === 'check_report')
      // Блок отчёта показываем с этапа «Итог проверки» и дальше, а также
      // всегда, если отчёт уже приложен.
      const showReport = reportDocs.length > 0 || hasVerdict(req)
        || (canEditDc && currentStatus !== 'contract_check')
      const docsOpen = expandedDocs.has(req.id)
      // Отметка — у свёрнутого: в раскрытом блоке текст виден сам. В «Удаленных» примечание не правят — черновик ждёт восстановления.
      const noteUnsaved = !openNotes.has(req.id) && !req.deleted_at && unsavedNotes.has(req.id)

      const submission = submissionOf(req)
      // Статус ОКС, комментарий и ответственный — только «Отдел по удорожанию», не в «Удаленных».
      const canEditSubmission = isCostIncreaseUser && !isDeletedTab

      const row = (
        <tr key={req.id} className={req.deleted_at ? 'row-deleted' : ''}>
          <td className="ui-rownum dcr-num-cell">
            <span className="dcr-num-value">{req.requestNo}</span>
            {/* Примечание — раскрытием под номером, как примечание по тендеру в реестре тендеров. */}
            {noteAvailable(req) && (
              <button
                type="button"
                className={`dcr-note-expand${openNotes.has(req.id) ? ' is-expanded' : ''}${req.notes ? ' has-note' : ''}${noteUnsaved ? ' is-unsaved' : ''}`}
                onClick={() => toggleNoteOpen(req.id)}
                aria-expanded={openNotes.has(req.id)}
                aria-label={openNotes.has(req.id) ? 'Скрыть примечание' : noteUnsaved ? 'Показать примечание: есть несохранённый текст' : 'Показать примечание'}
                title={noteUnsaved ? 'Примечание не сохранено — раскройте, чтобы дописать, сохранить или отменить' : req.notes ? `Примечание: ${req.notes.length > 200 ? `${req.notes.slice(0, 200)}…` : req.notes}` : 'Примечание — добавить'}
              >
                <span className="dcr-note-expand-chevron" aria-hidden>›</span>
              </button>
            )}
          </td>
          <td>
            <div className="dcr-object-name">
              {req.objects?.name || <span className="muted-dash">—</span>}
            </div>
            {(req.created_at || req.created_by_name) && (
              <div className="dcr-meta-line">
                <span className="dcr-meta-icon" aria-hidden><IconClock size={12} /></span>
                {req.created_at && <span className="ui-num">{formatShortDate(req.created_at)}</span>}
                {req.created_by_name && (
                  <>
                    <span className="dcr-meta-sep">·</span>
                    <PersonName full={req.created_by_name} titlePrefix="Создал" className="dcr-meta-author" />
                  </>
                )}
              </div>
            )}
            {/* task 365: ориентировочный срок согласования + inline-edit */}
            <div className="dcr-meta-deadline">
              <span className="dcr-meta-icon" aria-hidden title="Ориентировочный срок согласования"><IconCalendar size={12} /></span>
              {req.expected_approval_date ? (
                <button
                  type="button"
                  className="dcr-meta-deadline-value"
                  onClick={canEditDc ? (e) => openDeadlinePopover(req.id, e) : undefined}
                  disabled={!canEditDc}
                  title={canEditDc ? 'Ориентировочный срок согласования — изменить' : 'Ориентировочный срок согласования'}
                >
                  {formatShortDate(req.expected_approval_date)}г.
                </button>
              ) : canEditDc ? (
                <button
                  type="button"
                  className="dcr-meta-deadline-link"
                  onClick={(e) => openDeadlinePopover(req.id, e)}
                  title="Указать ориентировочный срок согласования"
                >
                  Указать срок
                </button>
              ) : (
                <span className="dcr-meta-deadline-empty">—</span>
              )}
              {deadlinePopover?.id === req.id && (
                <DeadlinePopover
                  initial={req.expected_approval_date || ''}
                  anchorRect={deadlinePopover.rect}
                  onClose={() => setDeadlinePopover(null)}
                  onSave={(newDate) => handleQuickSaveDeadline(req.id, newDate)}
                />
              )}
            </div>
            {/* Статус заявки, итог проверки и ответственный — под объектом (03.12.2026: отдельного столбца нет). */}
            <div className="dcr-object-status">
              <div className="dcr-status-wrap">
                <button
                  type="button"
                  className={`dcr-status-chip ${statusOpt?.className || ''}${isStatusOpen ? ' is-open' : ''}`}
                  onClick={(e) => canChangeStatus(currentStatus) && !isDeletedTab && toggleStatusPopover(e, req.id)}
                  disabled={!canChangeStatus(currentStatus) || isDeletedTab || statusBusy('stage', req.id)}
                  title={currentStatus === 'contract_check' && !canLeaveContractCheck
                    ? 'Снять статус «Проверка по договору» может только юрист ОСП или администратор'
                    : undefined}
                  aria-haspopup="listbox"
                  aria-expanded={isStatusOpen}
                >
                  <span>{STATUS_LABEL[currentStatus]}</span>
                  <span className="dcr-status-chev" aria-hidden>▾</span>
                </button>
                {isStatusOpen && (
                  <div className={`dcr-status-popover${statusPopoverUp ? ' is-up' : ''}`} role="listbox">
                    {STATUS_OPTIONS.map(opt => {
                      const isCurrent = opt.value === currentStatus
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="option"
                          aria-selected={isCurrent}
                          className={`dcr-status-popover-item ${opt.className}${isCurrent ? ' is-current' : ''}`}
                          onClick={() => {
                            if (!isCurrent) handleStatusChange(req.id, opt.value)
                            setStatusPopoverFor(null)
                          }}
                        >
                          <span className="dcr-status-popover-dot" />
                          {opt.label}
                          {isCurrent && <span className="dcr-status-popover-check" aria-hidden>✓</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
              {/* Итог сверки с договором: чем закончилась проверка.
                  Клик открывает окно с заключением и файлами отчёта. */}
              {hasVerdict(req) ? (
                <button
                  type="button"
                  className={`dcr-verdict-badge ${CHECK_STATUS_CLASS[req.check_status] || ''}`}
                  onClick={() => openVerdictModal(req)}
                  title={[
                    CHECK_STATUS_LABEL[req.check_status],
                    req.check_result_notes,
                    [req.checked_by_name, formatDateTime(req.checked_at)].filter(Boolean).join(' · '),
                  ].filter(Boolean).join('\n')}
                >
                  <span className="dcr-verdict-badge-text">{CHECK_STATUS_SHORT[req.check_status]}</span>
                  {req.checked_at && (
                    <span className="dcr-verdict-badge-date">{formatShortDate(req.checked_at)}</span>
                  )}
                </button>
              ) : canEditDc && !isDeletedTab && (canLeaveContractCheck || currentStatus !== 'contract_check') ? (
                <button
                  type="button"
                  className="dcr-verdict-add"
                  onClick={() => openVerdictModal(req)}
                  title="Зафиксировать итог проверки по договору"
                >+ Итог проверки</button>
              ) : null}
              <DcResponsiblePicker
                name={responsibleOf(req).name}
                value={respUserEnabled ? responsibleValue(req) : (contactRepById[req.responsible_contact_id] || req.responsible_contact_id || '')}
                options={respUserEnabled ? respOptionsFor(req) : responsibleOptions}
                canEdit={canEditDc && !isDeletedTab}
                onChange={(contactId) => handleSaveResponsible(req.id, contactId)}
              />
            </div>
          </td>
          <td>
            {req.counterparties?.name ? cpLabel(req.counterparties) : <span className="muted-dash">—</span>}
            {/* «Материал» и «Тип ДС» — в окне заявки (03.12.2026: в таблице не нужны). */}
          </td>
          {linkEnabled ? (
            // Договор, под ним № ДС и «в ДС» — один столбец: ДС — часть договора.
            <td className="dcr-cell-contract">
              <DcContractCell
                req={req}
                contracts={contracts}
                contractsById={contractsById}
                parties={contractParties}
                canEdit={canEditDc && !isDeletedTab}
                onChange={(contractId) => handleSaveContract(req, contractId)}
              />
              <div className="dcr-cell-dsnum dcr-dsnum-line">
                <span className="dcr-dsnum-label">№ ДС:</span>
                {req.ds_number
                  ? <BreakableId value={req.ds_number} className="ui-num-wrap" />
                  : <span className="muted-dash">—</span>}
              </div>
              <DcAmendmentMark
                req={req}
                contracts={contracts}
                contractsById={contractsById}
                canEdit={canEditDc && !isDeletedTab}
                onLink={(amendmentId) => handleSaveAmendment(req, amendmentId)}
              />
            </td>
          ) : (
            <td className="dcr-cell-dsnum">
              {req.ds_number
                ? <BreakableId value={req.ds_number} className="ui-num-wrap" />
                : <span className="muted-dash">—</span>}
            </td>
          )}
          <td className="dcr-cell-works">
            {/* До трёх строк, длиннее — «Показать полностью». */}
            <ClampText text={req.works_description} />
            {/* Подразделение — плашкой под описанием, как подразделение ВОР у тендеров. */}
            {linkEnabled && (
              <div className="dcr-division">
                <VorDivisionChip
                  subject="dc"
                  value={req.division}
                  canEdit={canEditDc && !isDeletedTab}
                  onChange={(v) => handleSaveDivision(req, v)}
                />
              </div>
            )}
          </td>
          {/* Суммы ДС одним блоком из двух частей: «Было ПСДЦ / ДС подрядчика / Согласовано ДС ОСП» и под двойной
              чертой «Было ВОР подрядчик / Стало ВОР ОСП» (06.11.2026); правятся прямо в ячейке. */}
          <td className="dcr-cell-amount">
            <DcRequestAmounts
              req={req}
              columns={amountColumns}
              canEdit={canEditDc}
              onSave={(field, v) => handleSaveAmount(req.id, field, v)}
            />
          </td>
          {stoEnabled && (
            // «Статус СТО» (миграция 20270311): статус работы СТО по заявке, под ним — ответственный СТО.
            <td className="dcr-cell-sto">
              {canEditSto ? (
                <WrapSelect
                  faceClassName={`dcr-material-select dcr-sub-select ${STO_STATUS_CLASS[stoStatusOf(req)] || ''}`}
                  label={STO_STATUS_LABEL[stoStatusOf(req)] || stoStatusOf(req)}
                  value={stoStatusOf(req)}
                  onChange={(e) => handleSaveStoStatus(req.id, e.target.value)}
                  disabled={statusBusy('sto', req.id)}
                  title="Статус СТО"
                  aria-label="Статус СТО"
                >
                  {STO_STATUS_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </WrapSelect>
              ) : (
                <span className={`dcr-sub-tag ${STO_STATUS_CLASS[stoStatusOf(req)] || ''}`}>
                  {STO_STATUS_LABEL[stoStatusOf(req)] || stoStatusOf(req)}
                </span>
              )}
              <StoRespPicker
                req={req}
                staff={stoList}
                canEdit={canEditSto}
                loadError={stoError}
                onChange={(v) => handleSaveStoUser(req.id, v)}
              />
            </td>
          )}
          <td className="dcr-cell-docs">
            {/* Путь к папке в хранилище — первым: с него начинают поиск
                документов, файлы на сайте лишь дополняют его.
                Правится прямо здесь, без захода в форму заявки. */}
            {renderFolderPath(req)}
            {/* Рабочие документы */}
            <div className="dcr-docs">
              {generalDocs.length > 0 && (
                <button
                  type="button"
                  className="dcr-docs-toggle"
                  onClick={() => toggleDocsExpanded(req.id)}
                  aria-expanded={docsOpen}
                >
                  <span className="dcr-docs-chev" aria-hidden>{docsOpen ? '▼' : '▶'}</span>
                  <svg
                    className="dcr-docs-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                  <span className="dcr-docs-summary">
                    Файлы: <strong>{generalDocs.length}</strong>
                  </span>
                </button>
              )}
              {docsOpen && generalDocs.length > 0 && (
                <div className="dcr-doc-chips">
                  {generalDocs.map(d => renderDocChip(d))}
                </div>
              )}
              {canEditDc && (
                <button
                  type="button"
                  className="dcr-doc-add"
                  onClick={() => handleDocPick(req.id, 'general')}
                  title="Добавить документ"
                >+ Документ</button>
              )}
            </div>

            {/* Отчёт по документам — результат этапа «Итог проверки». */}
            {showReport && (
              <div className={`dcr-final-docs dcr-report-docs${reportDocs.length > 0 ? ' has-final' : ''}`}>
                <div className="dcr-final-docs-title">
                  <IconFileSpreadsheet size={12} />
                  Отчёт по документам
                  {reportDocs.length > 0 && (
                    <span className="dcr-final-docs-count">{reportDocs.length}</span>
                  )}
                </div>
                {reportDocs.length > 0 && (
                  <div className="dcr-doc-chips">
                    {reportDocs.map(d => renderDocChip(d))}
                  </div>
                )}
                {canEditDc && !isDeletedTab && (
                  <button
                    type="button"
                    className="dcr-doc-add dcr-doc-add-final"
                    onClick={() => handleDocPick(req.id, 'check_report')}
                    title="Приложить отчёт по проверке документов"
                  >+ Отчёт</button>
                )}
              </div>
            )}

            {/* task 370: итоговые документы — отдельная секция,
                подсвечивается при наличии файлов. */}
            {/* Свёрнуты (03.12.2026): раскрываются нажатием на галочку — список файлов и «+ Итоговый документ». */}
            {(finalDocs.length > 0 || canEditDc) && (
              <div className={`dcr-final-docs${finalDocs.length > 0 ? ' has-final' : ''}${openFinalDocs.has(req.id) ? ' is-open' : ' is-collapsed'}`}>
                <button
                  type="button"
                  className="dcr-final-docs-title dcr-final-docs-toggle"
                  onClick={() => toggleFinalDocs(req.id)}
                  aria-expanded={openFinalDocs.has(req.id)}
                  title={openFinalDocs.has(req.id) ? 'Свернуть итоговые документы' : 'Показать итоговые документы'}
                >
                  <span className="dcr-final-docs-icon" aria-hidden><IconCheckMark size={12} /></span>
                  Итоговые документы
                  {finalDocs.length > 0 && (
                    <span className="dcr-final-docs-count">{finalDocs.length}</span>
                  )}
                  <span className="dcr-final-docs-chev" aria-hidden>▾</span>
                </button>
                {openFinalDocs.has(req.id) && finalDocs.length > 0 && (
                  <div className="dcr-doc-chips">
                    {finalDocs.map(d => renderDocChip(d))}
                  </div>
                )}
                {openFinalDocs.has(req.id) && canEditDc && (
                  <button
                    type="button"
                    className="dcr-doc-add dcr-doc-add-final"
                    onClick={() => handleDocPick(req.id, 'final')}
                    title="Добавить итоговый документ"
                  >+ Итоговый документ</button>
                )}
              </div>
            )}
          </td>
          {/* Статус ОКС: выбор прямо в ячейке; под ним — кто и когда сменил (ставит база)
              и комментарий. Перед последним столбцом («Действия»). */}
          {submissionEnabled && (
            <td className="dcr-cell-sub">
              {canEditSubmission ? (
                <WrapSelect
                  faceClassName={`dcr-material-select dcr-sub-select ${SUBMISSION_CLASS[submission] || ''}`}
                  label={SUBMISSION_LABEL[submission] || submission}
                  value={submission}
                  onChange={(e) => handleSaveSubmission(req.id, 'submission_check', e.target.value)}
                  disabled={statusBusy('oks', req.id)}
                  title="Статус ОКС: подаётся ли ДС заказчику"
                  aria-label="Статус ОКС"
                >
                  {SUBMISSION_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </WrapSelect>
              ) : (
                <span className={`dcr-sub-tag ${SUBMISSION_CLASS[submission] || ''}`}>
                  {SUBMISSION_LABEL[submission] || submission}
                </span>
              )}
              {req.submission_at && (
                <div className="dcr-sub-meta" title={`Статус ОКС изменил: ${req.submission_by_name || 'имя не записано'}, ${formatDateTime(req.submission_at)}`}>
                  {req.submission_by_name && (
                    <PersonName full={req.submission_by_name} titlePrefix="Статус ОКС изменил" className="dcr-meta-author" />
                  )}
                  <span className="ui-num">{formatShortDate(req.submission_at)}</span>
                </div>
              )}
              {subRespEnabled && (
                <SubRespPicker
                  req={req}
                  staff={costIncreaseStaff}
                  canEdit={canEditSubmission}
                  loadError={subStaffError}
                  loading={subCandidates.loading}
                  fromSettings={!subCandidates.missing}
                  onChange={(v) => handleSaveSubmissionResp(req.id, v)}
                />
              )}
              {canEditSubmission ? (
                <SubmissionCommentInput
                  value={req.submission_comment}
                  hint={SUBMISSION_HINT[submission]}
                  missing={submissionNeedsComment(req)}
                  onSave={(v) => handleSaveSubmission(req.id, 'submission_comment', v)}
                />
              ) : req.submission_comment && (
                <div className="dcr-sub-comment-text"><ClampText text={req.submission_comment} /></div>
              )}
            </td>
          )}
          <td className="actions-cell dcr-actions-cell">
            {/* Кнопки столбиком (03.12.2026). История доступна всем, кто видит заявку, — она только для чтения */}
            <button
              className="btn-icon btn-history"
              onClick={() => openHistory(req)}
              title="История изменений"
              aria-label="История изменений"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 3v5h5" />
                <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" />
                <path d="M12 7v5l3 2" />
              </svg>
            </button>
            {isDeletedTab ? (
              <>
                {canEditDc && (
                  <button type="button" className="btn-icon btn-restore" onClick={() => handleRestore(req.id)} title="Восстановить" aria-label="Восстановить заявку"><IconRestore /></button>
                )}
                {isAdmin && (
                  <button type="button" className="btn-icon btn-delete" onClick={() => handleHardDelete(req.id)} title="Удалить безвозвратно (админ)" aria-label="Удалить заявку безвозвратно"><IconTrash /></button>
                )}
              </>
            ) : canEditDc ? (
              <>
                <button type="button" className="btn-icon btn-edit" onClick={() => handleEdit(req)} title="Редактировать" aria-label="Редактировать заявку"><IconEdit /></button>
                <button type="button" className="btn-icon btn-delete" onClick={() => handleDelete(req.id)} title="Удалить" aria-label="Удалить заявку"><IconTrash /></button>
              </>
            ) : null}
          </td>
        </tr>
      )
      const note = renderNoteBlock(req)
    return (
      <Fragment key={req.id}>
        {row}
        {note && (
          <tr key={`${req.id}-note`} className={`vt-part dcr-note-row${req.deleted_at ? ' row-deleted' : ''}`}>
            <td colSpan={tableColumns.length}>{note}</td>
          </tr>
        )}
      </Fragment>
    )
  }
  const virtualRequests = filtered.length > VIRTUAL_DC_FROM
  const requestRowCache = new Map()
  const cachedRequestRow = (req) => {
    let row = requestRowCache.get(req.id)
    if (!row) {
      row = renderRequestRow(req)
      requestRowCache.set(req.id, row)
    }
    return row
  }

  // ── Доска ──
  const boardSet = BOARD_SETS[setKey]
  const who = { canEdit: canEditDc, isSto: isStoUser, isCost: isCostIncreaseUser, ordered: orderEnabled }
  const boardCanMove = canMoveIn(setKey, who)
  const moveNote = boardCanMove ? '' : {
    stage: 'Этап меняют те, кто правит заявки',
    sto: 'Статус СТО меняют сотрудники СТО и те, кто правит заявки',
    oks: 'Статус ОКС меняет отдел по удорожанию',
  }[setKey]
  // Незаконченный перенос виден только на доске. Тот же состав заявок — тот же массив: окно заявки и ввод в нём доску не перерисовывают.
  const boardList = moving ? filtered.map(r => (r.id === moving.id ? { ...r, ...moving.patch } : r)) : filtered
  const boardRowsRef = useRef([])
  if (boardRowsRef.current.length !== boardList.length || boardList.some((r, i) => r !== boardRowsRef.current[i])) boardRowsRef.current = boardList
  refreshBoardRef.current = () => {
    if (!isBoard || showModal || verdictShown || movingRef.current || edits.active() || document.querySelector('.dcb-board.is-dragging')) return
    if (Date.now() - readAtRef.current >= 60000) fetchRequests()
  }
  const titleOf = useCallback((req) => {
    const no = (req.ds_number || '').trim()
    const ds = !no ? 'без № ДС' : (/^дс/i.test(no) ? no : `ДС № ${no}`).replace(/ /g, '\u00a0')
    return req.counterparties?.name ? `${cpLabel(req.counterparties)} / ${ds}` : ds
  }, [cpLabel])
  const filesOf = useCallback(req => (docsByReq.get(req.id) || []).length + (chatFileCounts.get(req.id) || 0), [docsByReq, chatFileCounts])
  const leaveBlocked = req => (setKey === 'stage' && req.status === 'contract_check' && !canLeaveContractCheck
    ? 'Из «Проверки по договору» заявку переводит юрист ОСП или администратор' : '')
  const boardCalls = useRef(null)
  boardCalls.current = {
    onMove: moveOnBoard,
    onAdd: handleAddNew,
    blockedReason: leaveBlocked,
    onAction: (req, type, value) => {
      if (type === 'open') setDetailId(req.id)
      else if (type === 'move') moveOnBoard(req, value, undefined, req[boardSet.field] ?? null)
      else if (type === 'history') openHistory(req)
      else if (type === 'edit') handleEdit(req)
      else if (type === 'delete') handleDelete(req.id)
    },
  }
  const boardProps = useMemo(() => Object.fromEntries(
    ['onMove', 'onAdd', 'blockedReason', 'onAction'].map(name => [name, (...args) => boardCalls.current[name](...args)]),
  ), [])

  const boardFilters = (
    <>
      <FilterDropdown
        label="" multiple searchable searchPlaceholder="Поиск сотрудника…" allLabel="Ответственный" icon={<IconUser size={15} />}
        value={activeRespFilter} onChange={setFilterResponsibleIds} options={responsibleFilterOptions}
      />
      {setKey === 'oks' && !isDeletedTab && subRespEnabled && (
        <FilterDropdown
          label="" multiple searchable searchPlaceholder="Поиск сотрудника…" allLabel="Ответственный ОКС" icon={<IconUser size={15} />}
          value={filterSubResps} onChange={setFilterSubResps} options={subRespOptions}
        />
      )}
      <FilterDropdown
        label="" allLabel="Срок" icon={<IconCalendar size={15} />}
        value={filterDeadline} onChange={v => setFilterDeadline(v || '')} options={[{ value: '', label: 'Любой срок' }, ...DEADLINE_FILTERS]}
      />
      <FilterDropdown
        label="" multiple searchable searchPlaceholder="Поиск объекта…" allLabel="Объект" icon={<IconObject size={15} />}
        value={filterObjectIds} onChange={setFilterObjectIds} options={objects.map(o => ({ value: o.id, label: o.name }))}
      />
      <FilterDropdown
        label="" multiple searchable searchPlaceholder="Поиск контрагента…" allLabel="Контрагент" icon={<IconHardHat size={15} />}
        value={filterCounterpartyIds} onChange={setFilterCounterpartyIds} options={counterpartyFilterOptions} matchOption={matchCounterpartyOption}
      />
      {linkEnabled && (
        <FilterDropdown
          label="" multiple allLabel="Подразделение" icon={<IconTag size={15} />}
          value={filterDivisions} onChange={setFilterDivisions}
          options={[...VOR_DIVISIONS, { value: NO_VOR_DIVISION, label: 'Не указано' }].map(d => ({ value: d.value, label: `${d.label} (${divisionCounts.get(d.value) || 0})` }))}
        />
      )}
    </>
  )
  const boardFiltersOn = [activeRespFilter.length, subRespFilterOn, filterDeadline, filterObjectIds.length, filterCounterpartyIds.length, divisionFilterOn].filter(Boolean).length
  const boardActions = (
    <>
      <button type="button" className="dc-mode-toggle" onClick={() => setShowSectionDocs(true)} title="Материалы раздела: шаблон «Было-Стало»"><IconDocsStack size={15} />Документы</button>
      {externalLink
        ? <a className="dc-mode-toggle" href={externalLink} target="_blank" rel="noopener noreferrer" title={externalLink}><IconLink size={15} />Общая таблица отделов</a>
        : canEditDc && <button type="button" className="dc-mode-toggle" onClick={openLinkEditor} title="Задать ссылку на общую таблицу"><IconLink size={15} />Указать ссылку</button>}
      {canEditDc && externalLink && (
        <button type="button" className="dc-mode-toggle dcb-icon-btn" onClick={openLinkEditor} title="Изменить ссылку" aria-label="Изменить ссылку"><IconEdit size={14} /></button>
      )}
      <button type="button" className="dc-mode-toggle" onClick={handleExportExcel} title="Выгрузить заявки по фильтрам в Excel"><IconFileSpreadsheet size={15} />Excel</button>
      <button
        type="button" className={`dc-mode-toggle dc-mode-toggle--deleted${isDeletedTab ? ' is-active' : ''}`} aria-pressed={isDeletedTab}
        onClick={() => setBoardDeleted(!isDeletedTab)}
      ><IconTrash size={15} />Удалённые ({counts.deleted})</button>
    </>
  )
  const boardView = (
    <div className={`doc-check-page ui-work${isDeletedTab ? '' : ' is-board'}`}>
      <DcBoardHeader
        isPhone={isPhone} view={view} onView={chooseView} search={searchQuery} onSearch={setSearchQuery}
        actions={boardActions} onAdd={canEditDc ? handleAddNew : null}
        filters={boardFilters} filtersOn={boardFiltersOn}
        onReset={() => { setFilterResponsibleIds([]); setFilterSubResps([]); setFilterDeadline(''); setFilterObjectIds([]); setFilterCounterpartyIds([]); setFilterDivisions([]) }}
        sets={sets} setKey={setKey} onSet={chooseSet} moveNote={moveNote} deleted={isDeletedTab}
        hideDone={hideDone} onHideDone={toggleHideDone} doneCount={filtered.filter(r => r.status === 'completed').length}
      />
      {isDeletedTab ? (
        <div className="dc-mode-banner">
          Удалённые заявки. «Восстановить» возвращает заявку на доску.
          <button type="button" className="dc-reset" onClick={() => setBoardDeleted(false)}>К доске</button>
        </div>
      ) : !requestsLoaded ? <div className="loading">Загрузка...</div> : (
        <DcBoard
          key={setKey} set={boardSet} requests={boardRowsRef.current} hideClosed={hideDone && setKey === 'stage'} canMove={boardCanMove}
          canPlace={canPlaceIn(setKey, who)} canEdit={canEditDc} windowOpen={verdictShown} waiting={!!moving} tracks={sets}
          titleOf={titleOf} responsibleOf={responsibleOf} filesOf={filesOf} talkOf={talk.talkOf} onOpen={setDetailId} {...boardProps}
        />
      )}
    </div>
  )

  // ── Окно заявки ──
  const detail = isBoard && detailId ? requests.find(r => r.id === detailId && !r.deleted_at) : null
  // «Документы» окна — общий с окном ДП/ДС блок; здесь — разделы и правила: пока итога проверки нет, отчёт из окна не добавляют.
  const renderWindowDocs = (req, docs, chatFiles, talkReady) => {
    const canAdd = key => canEditDc && !(key === 'check_report' && (req.status || 'in_work') === 'contract_check' && !hasVerdict(req))
    const inDocs = new Set(docs.map(d => d.id))
    const posted = new Set(chatFiles.map(d => d.id))
    const sections = DOC_SECTIONS.map(s => ({
      key: s.key, title: s.key === 'general' ? 'Рабочие документы' : s.label, docs: docs.filter(s.has), canAdd: canAdd(s.key), canTake: canAdd(s.key),
    }))
    const talkFiles = [...docs.filter(isMovedToChat), ...chatFiles.filter(f => !inDocs.has(f.id))]
    if (talkFiles.length || (canEditDc && talkReady)) {
      sections.push({ key: CHAT_SECTION.key, title: CHAT_SECTION.label, docs: talkFiles, canAdd: false, canTake: canEditDc && talkReady, chat: true })
    }
    return (
      <RequestDocs
        requestId={req.id}
        sections={sections}
        canEdit={canEditDc}
        postedIds={posted}
        onAdd={key => handleDocPick(req.id, key)}
        onDropFiles={(key, files) => {
          if (files.length > 1) alert('Добавляйте файлы по одному: у каждого своё описание')
          else setDocUpload({ requestId: req.id, file: files[0], description: '', category: key })
        }}
        onMove={(doc, key) => handleDocMove(req.id, doc, key, posted.has(doc.id))}
        onViewMd={setMdPreview}
        onPreview={setPreviewDoc}
        onDownload={handleDocDownload}
        onDelete={handleDocDelete}
        onChanged={handleDocChanged}
      />
    )
  }

  const renderWindow = (req) => {
    const docs = docsByReq.get(req.id) || []
    const status = req.status || 'in_work'
    const canStage = canChangeStatus(status)
    const canSto = canEditDc || isStoUser
    // Статус набора: выбор с цветной точкой его колонки, без права — только текст.
    const statusField = (key, editable, onChange) => {
      const target = BOARD_SETS[key]
      const col = columnOf(target, req)
      const face = <span className="dcb-stage" style={{ '--dcs': col.color }}>{col.label}</span>
      if (!editable) return face
      return (
        <WrapSelect
          faceClassName="dcr-material-select dcb-face" label={face} value={col.value} aria-label={target.label} disabled={statusBusy(key, req.id)}
          onChange={e => onChange(e.target.value)}
        >
          {target.columns.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </WrapSelect>
      )
    }
    return (
      <DcRequestWindow
        key={req.id}
        cardId={req.id}
        title={titleOf(req)}
        sub={[`№ ${req.requestNo}`, req.objects?.name || 'объект не указан', `создана ${formatShortDate(req.created_at)}${req.created_by_name ? `, ${req.created_by_name}` : ''}`].join(' · ')}
        layer={[showModal && 'form', verdictShown && 'verdict', historyFor && 'history', docUpload && 'upload', previewDoc && 'preview', mdPreview && 'md'].filter(Boolean).join()}
        popover={!!deadlinePopover}
        onEdit={canEditDc ? () => handleEdit(req) : null}
        onHistory={() => openHistory(req)}
        onClose={() => setDetailId(null)}
        talk={talk.ready ? {
          currentUserId: user?.id, readMark: talk.markOf(req.id), refreshKey: talk.refreshKey, onCounts: talk.onCounts, onSeen: talk.onSeen,
          onOpenFile: setPreviewDoc, onFilesSent: fetchAllDocs,
        } : null}
        left={({ chatFiles, talkReady }) => (
          <>
            <WinBox title="Описание ДС"><p className={`dc-box-text${req.works_description ? '' : ' dc-box-empty'}`}>{req.works_description || 'Описания нет'}</p></WinBox>
            <WinBox title="Суммы, руб. с НДС 22%">
              <div className="dcb-pad dcb-amounts">
                <DcRequestAmounts req={req} columns={amountColumns} canEdit={canEditDc} onSave={(field, v) => handleSaveAmount(req.id, field, v)} />
              </div>
            </WinBox>
            <WinBox title="Документы" aside={docs.length + chatFiles.filter(f => !docs.some(d => d.id === f.id)).length}>
              <div className="dcb-pad">
                {renderFolderPath(req)}
                {renderWindowDocs(req, docs, chatFiles, talkReady)}
              </div>
            </WinBox>
          </>
        )}
        right={(
          <>
            <WinBox title="Заявка">
              <dl className="dc-kv">
                <WinRow label="Этап">
                  {statusField('stage', canStage, v => handleStatusChange(req.id, v))}
                  {canEditDc && !canStage && <div className="dcb-hint">Дальше переводит юрист ОСП или администратор</div>}
                </WinRow>
                <WinRow label="Итог проверки">
                  {hasVerdict(req) ? (
                    <button type="button" className={`dcr-verdict-badge ${CHECK_STATUS_CLASS[req.check_status] || ''}`} onClick={() => openVerdictModal(req)} title="Заключение и файлы отчёта">
                      <span className="dcr-verdict-badge-text">{CHECK_STATUS_SHORT[req.check_status]}</span>
                      {req.checked_at && <span className="dcr-verdict-badge-date">{formatShortDate(req.checked_at)}</span>}
                    </button>
                  ) : canStage ? <button type="button" className="dcr-verdict-add" onClick={() => openVerdictModal(req)}>+ Итог проверки</button> : <span className="muted-dash">—</span>}
                </WinRow>
                <WinRow label="Ответственный">
                  <DcResponsiblePicker
                    name={responsibleOf(req).name}
                    value={respUserEnabled ? responsibleValue(req) : (contactRepById[req.responsible_contact_id] || req.responsible_contact_id || '')}
                    options={respUserEnabled ? respOptionsFor(req) : responsibleOptions} canEdit={canEditDc} onChange={v => handleSaveResponsible(req.id, v)}
                  />
                </WinRow>
                <WinRow label="Срок согласования">
                  {canEditDc ? (
                    <button type="button" className={req.expected_approval_date ? 'dcr-meta-deadline-value' : 'dcr-meta-deadline-link'} onClick={e => openDeadlinePopover(req.id, e)}>
                      {req.expected_approval_date ? formatShortDate(req.expected_approval_date) : 'Указать срок'}
                    </button>
                  ) : req.expected_approval_date ? formatShortDate(req.expected_approval_date) : <span className="muted-dash">—</span>}
                  {deadlinePopover?.id === req.id && (
                    <DeadlinePopover initial={req.expected_approval_date || ''} anchorRect={deadlinePopover.rect} onClose={() => setDeadlinePopover(null)} onSave={d => handleQuickSaveDeadline(req.id, d)} />
                  )}
                </WinRow>
                {linkEnabled && (
                  <>
                    <WinRow label="Договор">
                      <DcContractCell req={req} contracts={contracts} contractsById={contractsById} parties={contractParties} canEdit={canEditDc} onChange={id => handleSaveContract(req, id)} />
                      {' '}<DcAmendmentMark req={req} contracts={contracts} contractsById={contractsById} canEdit={canEditDc} onLink={id => handleSaveAmendment(req, id)} />
                    </WinRow>
                    <WinRow label="Подразделение"><VorDivisionChip subject="dc" value={req.division} canEdit={canEditDc} onChange={v => handleSaveDivision(req, v)} /></WinRow>
                  </>
                )}
                {req.ds_type && <WinRow label="Тип ДС">{DS_TYPE_LABEL[req.ds_type] || req.ds_type}</WinRow>}
              </dl>
            </WinBox>
            {stoEnabled && (
              <WinBox title="СТО">
                <dl className="dc-kv">
                  <WinRow label="Статус">{statusField('sto', canSto, v => handleSaveStoStatus(req.id, v))}</WinRow>
                  <WinRow label="Ответственный"><StoRespPicker req={req} staff={stoList} canEdit={canSto} loadError={stoError} onChange={v => handleSaveStoUser(req.id, v)} /></WinRow>
                </dl>
              </WinBox>
            )}
            {submissionEnabled && (
              <WinBox title="ОКС">
                <dl className="dc-kv">
                  <WinRow label="Статус">
                    {statusField('oks', isCostIncreaseUser, v => handleSaveSubmission(req.id, 'submission_check', v))}
                    {req.submission_at && <div className="dcb-meta">{[req.submission_by_name, formatShortDate(req.submission_at)].filter(Boolean).join(' · ')}</div>}
                  </WinRow>
                  {subRespEnabled && (
                    <WinRow label="Ответственный">
                      {isCostIncreaseUser || req.submission_resp_name ? (
                        <SubRespPicker
                          req={req} staff={costIncreaseStaff} canEdit={isCostIncreaseUser} loadError={subStaffError} loading={subCandidates.loading}
                          fromSettings={!subCandidates.missing} onChange={v => handleSaveSubmissionResp(req.id, v)}
                        />
                      ) : <span className="muted-dash">Не назначен</span>}
                    </WinRow>
                  )}
                  <WinRow label="Комментарий">
                    {isCostIncreaseUser ? (
                      <SubmissionCommentInput
                        value={req.submission_comment} hint={SUBMISSION_HINT[submissionOf(req)]} missing={submissionNeedsComment(req)}
                        onSave={v => handleSaveSubmission(req.id, 'submission_comment', v)}
                      />
                    ) : req.submission_comment || <span className="muted-dash">—</span>}
                  </WinRow>
                </dl>
              </WinBox>
            )}
            {noteAvailable(req) && (
              <DcRequestNoteBlock
                value={req.notes} canEdit={canEditDc || isCostIncreaseUser} onSave={(text, base) => handleSaveNote(req.id, text, base)}
                draft={noteDraftOf(req.id)} onDraft={draft => setNoteDraft(req.id, draft)}
              />
            )}
          </>
        )}
      />
    )
  }

  return (
    // dcr-dense — плотный вариант реестра (DcRequestsPage.css, конец файла);
    // на телефоне заявки идут карточками, их вид не меняем. Доска — своим корнем рядом: окна страницы остаются со стилями реестра.
    <>
    {isBoard && boardView}
    <div ref={pageRef} className={`dc-requests-page contract-registry ui-work${isPhone ? '' : ' dcr-dense'}${isBoard ? ' is-under-board' : ''}`}>
      {!isBoard && (
      <>
      <div className="registry-header">
        <h2>
          <IconTile tone="coral" className="dcr-title-icon"><IconDcRequest /></IconTile>
          Заявка на ДС
        </h2>
        <ViewSwitch view={view} onChange={chooseView} />
        <div className="dcr-header-actions">
          {/* Документы раздела — материалы и шаблоны по заявкам (DcRequestDocsModal), как в тендерах. */}
          <button
            type="button"
            className="dcr-link-btn"
            onClick={() => setShowSectionDocs(true)}
            title="Материалы раздела: шаблон «Было-Стало»"
          >
            <IconDocsStack size={15} />
            <span>Документы</span>
          </button>
          {/* task 324: ссылка на общую таблицу с отделами (хранится в app_settings) */}
          {externalLink ? (
            <a
              href={externalLink}
              target="_blank"
              rel="noopener noreferrer"
              className="dcr-link-btn"
              title={externalLink}
            >
              <IconLink size={15} />
              <span>Общая таблица отделов</span>
            </a>
          ) : canEditDc && (
            <button
              type="button"
              className="dcr-link-btn dcr-link-btn-empty"
              onClick={openLinkEditor}
              title="Задать ссылку на общую таблицу"
            >
              <IconLink size={15} />
              <span>Указать ссылку</span>
            </button>
          )}
          {canEditDc && externalLink && (
            <button
              type="button"
              className="dcr-link-edit"
              onClick={openLinkEditor}
              title="Изменить ссылку"
              aria-label="Изменить ссылку"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
              </svg>
            </button>
          )}
          {/* task 370: выгрузка текущей выборки в Excel */}
          <button
            type="button"
            className="btn-secondary dcr-export-btn"
            onClick={handleExportExcel}
            title="Выгрузить текущую выборку в Excel"
          >
            <IconFileSpreadsheet />
            <span>Excel</span>
          </button>
          {canEditDc && (
            <button className="btn-primary" onClick={handleAddNew}>+ Добавить заявку</button>
          )}
        </div>
      </div>

      <div className="status-tabs">
        {TABS.map(tab => (
          <button
            key={tab.key}
            className={`status-tab ${activeTab === tab.key ? 'active' : ''} ${tab.key === 'deleted' ? 'tab-deleted' : ''}`}
            onClick={() => {
              setActiveTab(tab.key)
              // Вкладка статуса сама задаёт статус — мультифильтр с ней конфликтует.
              if (tab.key !== 'all') setFilterStatuses([])
            }}
          >
            {tab.label}
            <span className="tab-count">{counts[tab.key]}</span>
          </button>
        ))}
      </div>

      <div className="dcr-toolbar">
        <div className="ui-search">
          <IconSearch />
          {/* Короткая подсказка помещается целиком; где ищет поле — в aria-label. */}
          <input
            type="search"
            className="dcr-search"
            placeholder="Объект, контрагент, № ДС, работы"
            aria-label="Поиск по номеру заявки, объекту, контрагенту, номеру ДС и описанию работ"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        {/* Фильтр по нескольким статусам сразу. На вкладке конкретного статуса
            он бы только сужал до нуля, поэтому выбор статусов переводит на «Все». */}
        {!isDeletedTab && (
          <div className={`dcr-filter-drop${filterStatuses.length ? ' is-active' : ''}`}>
            <FilterDropdown
              label=""
              multiple
              allLabel="Все статусы"
              value={filterStatuses}
              onChange={(next) => {
                setFilterStatuses(next)
                if (next.length > 0 && activeTab !== 'all') setActiveTab('all')
              }}
              options={STATUS_OPTIONS.map(o => ({ value: o.value, label: o.label }))}
            />
          </div>
        )}
        <div className={`dcr-filter-drop${filterObjectIds.length ? ' is-active' : ''}`}>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Поиск объекта…"
            allLabel="Все объекты"
            icon={<IconObject size={15} />}
            value={filterObjectIds}
            onChange={setFilterObjectIds}
            options={objects.map(o => ({ value: o.id, label: o.name }))}
          />
        </div>
        <div className={`dcr-filter-drop${filterCounterpartyIds.length ? ' is-active' : ''}`}>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Поиск контрагента…"
            allLabel="Все контрагенты"
            icon={<IconHardHat size={15} />}
            value={filterCounterpartyIds}
            onChange={setFilterCounterpartyIds}
            options={counterpartyFilterOptions}
            matchOption={matchCounterpartyOption}
            disabled={counterpartyFilterOptions.length === 0}
          />
        </div>
        {/* Ответственный за заявку: на компьютере — в заголовке столбца «Объект», на телефоне шапки нет — здесь. */}
        {isPhone && (
          <div className={`dcr-filter-drop${activeRespFilter.length ? ' is-active' : ''}`}>
            <RespFilter value={activeRespFilter} onChange={setFilterResponsibleIds} options={responsibleFilterOptions} />
          </div>
        )}
        {/* Подразделение — те же подразделения, что у тендеров (подразделения ВОР). */}
        {linkEnabled && (
          <div className={`dcr-filter-drop${filterDivisions.length ? ' is-active' : ''}`}>
            <VorDivisionFilter subject="dc" value={filterDivisions} onChange={setFilterDivisions} counts={divisionCounts} />
          </div>
        )}
        {/* Ответственный за статус ОКС: на компьютере — в заголовке столбца, на телефоне шапки нет — здесь. */}
        {subRespEnabled && isPhone && (
          <div className={`dcr-filter-drop${filterSubResps.length ? ' is-active' : ''}`}>
            <SubRespFilter value={filterSubResps} onChange={setFilterSubResps} options={subRespOptions} />
          </div>
        )}
        {submissionEnabled && isPhone && (
          <div className={`dcr-filter-drop${filterSubChecks.length ? ' is-active' : ''}`}>
            <SubStatusFilter value={filterSubChecks} onChange={setFilterSubChecks} options={subCheckOptions} />
          </div>
        )}
        {(filterStatuses.length > 0 || filterObjectIds.length > 0 || filterCounterpartyIds.length > 0 || activeRespFilter.length > 0 || divisionFilterOn || subRespFilterOn || subCheckFilterOn) && (
          <button
            type="button"
            className="dcr-filter-clear"
            onClick={() => { setFilterStatuses([]); setFilterObjectIds([]); setFilterCounterpartyIds([]); setFilterResponsibleIds([]); setFilterDivisions([]); setFilterSubResps([]); setFilterSubChecks([]) }}
            title="Сбросить фильтры"
          >Сбросить</button>
        )}
        {/* Ширины столбцов, выставленные перетаскиванием границ, — вернуть как было. */}
        {!isPhone && (
          <ColumnWidthsReset widths={colWidths} className="dcr-widths-reset" title="Вернуть ширины столбцов по умолчанию">
            Ширина столбцов по умолчанию
          </ColumnWidthsReset>
        )}
      </div>
      </>
      )}

      {isBoard && !isDeletedTab ? null : !requestsLoaded ? (
        <div className="loading">Загрузка...</div>
      ) : isPhone ? (
        filtered.length === 0 ? (
          <div className="no-data" style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-tertiary)' }}>
            {searchQuery ? 'Ничего не найдено.' : isDeletedTab ? 'Нет удалённых заявок.' : 'Заявок пока нет.'}
          </div>
        ) : (
          <div className="mcard-list">
            {filtered.map((req) => {
              const currentStatus = req.status || 'in_work'
              const statusOpt = STATUS_OPTIONS.find(o => o.value === currentStatus)
              const docsCount = (docsByReq.get(req.id) || []).filter(d => !isMovedToChat(d)).length
              const contract = contractsById.get(req.contract_id)
              const amendment = contractsById.get(req.amendment_id)
              return (
                <div key={req.id} className={`mcard${req.deleted_at ? ' row-deleted' : ''}`}>
                  <div className="mcard-head">
                    <span className="mcard-num">
                      № {req.requestNo}
                      <small className="mcard-id"> · {req.ds_number ? `№ ДС ${req.ds_number}` : '№ ДС не присвоен'}</small>
                    </span>
                    <span className={`status-badge ${statusOpt?.className || ''}`}>{STATUS_LABEL[currentStatus]}</span>
                  </div>
                  <div className="mcard-title">{req.objects?.name || '—'}</div>
                  {req.works_description && <div className="mcard-desc"><ClampText text={req.works_description} lines={4} /></div>}
                  <div className="mcard-rows">
                    <div className="mcard-row">
                      <span className="mcard-label">Контрагент</span>
                      <span className="mcard-value">{req.counterparties?.name ? cpLabel(req.counterparties) : '—'}</span>
                    </div>
                    {linkEnabled && (
                      <div className="mcard-row">
                        <span className="mcard-label">Договор</span>
                        <span className="mcard-value">
                          {req.contract_id ? (contract ? contractLabel(contract) : 'выбран') : '—'}
                          {req.amendment_id && (
                            <small className="dcr-sub-mcard-meta">Занесена в {amendment ? amendmentLabel(amendment) : 'ДС'}</small>
                          )}
                        </span>
                      </div>
                    )}
                    {linkEnabled && req.division && (
                      <div className="mcard-row">
                        <span className="mcard-label">Подразделение</span>
                        <span className="mcard-value">{VOR_DIVISION_LABEL[req.division] || req.division}</span>
                      </div>
                    )}
                    {req.ds_type && (
                      <div className="mcard-row">
                        <span className="mcard-label">Тип ДС</span>
                        <span className="mcard-value">{DS_TYPE_LABEL[req.ds_type] || req.ds_type}</span>
                      </div>
                    )}
                    {req.material_type && (
                      <div className="mcard-row">
                        <span className="mcard-label">Материал</span>
                        <span className="mcard-value">{MATERIAL_LABEL[req.material_type] || '—'}</span>
                      </div>
                    )}
                    {/* Суммы — тем же блоком, что в таблице (две части), только просмотр. */}
                    <div className="mcard-amounts">
                      <DcRequestAmounts req={req} columns={amountColumns} />
                    </div>
                    <div className="mcard-row">
                      <span className="mcard-label">Ответственный</span>
                      <span className="mcard-value">{responsibleOf(req).name || '—'}</span>
                    </div>
                    <div className="mcard-row">
                      <span className="mcard-label">Ориент. срок</span>
                      <span className="mcard-value">{req.expected_approval_date ? formatShortDate(req.expected_approval_date) : '—'}</span>
                    </div>
                    {/* Итог сверки с договором: на телефоне — строкой, клик открывает
                        то же окно с заключением и файлами. */}
                    <div className="mcard-row">
                      <span className="mcard-label">Итог проверки</span>
                      <span className="mcard-value">
                        {hasVerdict(req) ? (
                          <button
                            type="button"
                            className={`dcr-verdict-badge ${CHECK_STATUS_CLASS[req.check_status] || ''}`}
                            onClick={() => openVerdictModal(req)}
                          >
                            <span className="dcr-verdict-badge-text">{CHECK_STATUS_SHORT[req.check_status]}</span>
                          </button>
                        ) : canEditDc && !req.deleted_at ? (
                          <button
                            type="button"
                            className="dcr-verdict-add"
                            onClick={() => openVerdictModal(req)}
                          >+ Итог проверки</button>
                        ) : '—'}
                      </span>
                    </div>
                    {stoEnabled && (
                      <div className="mcard-row">
                        <span className="mcard-label">Статус СТО</span>
                        <span className="mcard-value">
                          {STO_STATUS_LABEL[stoStatusOf(req)] || stoStatusOf(req)}
                          {req.sto_name && <small className="dcr-sub-mcard-meta">{req.sto_name}</small>}
                        </span>
                      </div>
                    )}
                    {/* Статус ОКС (подача заказчику) — на телефоне только просмотр, как материал и тип ДС. */}
                    {submissionEnabled && (
                      <div className="mcard-row">
                        <span className="mcard-label">Статус ОКС</span>
                        <span className="mcard-value">
                          {SUBMISSION_LABEL[submissionOf(req)]}
                          {req.submission_at && (
                            <small className="dcr-sub-mcard-meta">
                              {[req.submission_by_name, formatShortDate(req.submission_at)].filter(Boolean).join(' · ')}
                            </small>
                          )}
                        </span>
                      </div>
                    )}
                    {subRespEnabled && (
                      <div className="mcard-row">
                        <span className="mcard-label">Ответственный ОКС</span>
                        <span className="mcard-value">{req.submission_resp_name || 'Не назначен'}</span>
                      </div>
                    )}
                    {submissionEnabled && req.submission_comment && (
                      <div className="mcard-row">
                        <span className="mcard-label">Комментарий</span>
                        <span className="mcard-value"><ClampText text={req.submission_comment} lines={4} /></span>
                      </div>
                    )}
                  </div>
                  {renderNote(req)}
                  <div className="mcard-foot">
                    {docsCount > 0 && <span className="mcard-chip" aria-label={`Файлов: ${docsCount}`}><PaperclipIcon size={12} /> {docsCount}</span>}
                    <div className="mcard-actions">
                      <button
                        className="btn-icon btn-history"
                        onClick={() => openHistory(req)}
                        title="История изменений"
                        aria-label="История изменений"
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 3v5h5" />
                          <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" />
                          <path d="M12 7v5l3 2" />
                        </svg>
                      </button>
                      {isDeletedTab ? (
                        <>
                          {canEditDc && (
                            <button type="button" className="btn-icon btn-restore" onClick={() => handleRestore(req.id)} title="Восстановить" aria-label="Восстановить"><IconRestore /></button>
                          )}
                          {isAdmin && (
                            <button type="button" className="btn-icon btn-delete" onClick={() => handleHardDelete(req.id)} title="Удалить безвозвратно" aria-label="Удалить безвозвратно"><IconTrash /></button>
                          )}
                        </>
                      ) : canEditDc ? (
                        <button type="button" className="btn-icon btn-edit" onClick={() => handleEdit(req)} title="Редактировать" aria-label="Редактировать"><IconEdit /></button>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )
      ) : (
        <div className="table-container">
          {/* is-fit (таблица помещается без прокрутки) ставит useColumnWidths прямо в DOM, без перерисовки страницы. */}
          <table
            ref={colWidths.tableRef}
            style={colWidths.tableStyle}
            className={`dcr-table${linkEnabled ? ' has-link' : ''}${submissionEnabled ? ' has-sub' : ''}`}
          >
            {/* Ширины — DCR_COLUMNS (по умолчанию) и свои, перетаскиванием границ в заголовке; окно шире суммы —
                растут все столбцы пропорционально. Связанное — в одном столбце, иначе таблица не помещается в окно:
                № ДС — под договором, ответственный — под статусом, комментарий — под статусом ОКС. */}
            <colgroup>
              {tableColumns.map(c => (
                <col key={c.key} data-col={c.key} className={`dcr-col-${c.key}`} style={colWidths.colStyle(c.key)} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th style={{ textAlign: 'center' }}>№{resizer('num')}</th>
                {/* Под названием объекта — статус и ответственный заявки: фильтр по ответственному здесь же. */}
                <th className={activeRespFilter.length ? 'dcr-th-filtered' : undefined}>
                  <RespFilter inHeader value={activeRespFilter} onChange={setFilterResponsibleIds} options={responsibleFilterOptions} />
                  {resizer('object')}
                </th>
                <th>Контрагент{resizer('cp')}</th>
                <th>{linkEnabled ? 'Договор и № ДС' : '№ ДС'}{resizer(linkEnabled ? 'contract' : 'dsnum')}</th>
                <th>Описание ДС{resizer('desc')}</th>
                {/* task 370: суммы ДС с НДС 22% перед статусом; заголовок — по левому краю, как у остальных столбцов и
                    подписей блока сумм (06.11.2026: справа над ним оставалось пустое место) */}
                <th>Сумма, руб. с НДС 22%{resizer('amount')}</th>
                {stoEnabled && <th>Статус СТО{resizer('sto')}</th>}
                <th>Документы{resizer('docs')}</th>
                {/* Статус ОКС — подаётся ли ДС заказчику; под ним пояснение (номер письма, срок…).
                    Перед последним столбцом («Действия»). Название — кнопка фильтра по ответственному. */}
                {submissionEnabled && (
                  <th className={subRespFilterOn || subCheckFilterOn ? 'dcr-th-filtered' : undefined}>
                    {subRespEnabled ? (
                      <SubRespFilter inHeader value={filterSubResps} onChange={setFilterSubResps} options={subRespOptions}
                        extra={<SubStatusFilter inHeader value={filterSubChecks} onChange={setFilterSubChecks} options={subCheckOptions} />}
                        extraChosen={<SubStatusChosen value={filterSubChecks} onChange={setFilterSubChecks} />} />
                    ) : (
                      <span className={`dcr-th-sub dcr-th-sub-plain${filterSubChecks.length ? ' is-status-active' : ''}`}>
                        <span className="dcr-th-sub-line">
                          <span className="dcr-th-sub-title">Статус ОКС</span>
                          <SubStatusFilter inHeader value={filterSubChecks} onChange={setFilterSubChecks} options={subCheckOptions} />
                        </span>
                        <SubStatusChosen value={filterSubChecks} onChange={setFilterSubChecks} />
                      </span>
                    )}
                    {resizer('sub')}
                  </th>
                )}
                <th><span className="ui-sr-only">Действия</span></th>
              </tr>
            </thead>
            {filtered.length === 0 ? (
              <tbody>
                  <tr>
                    <td colSpan={tableColumns.length} className="no-data" style={{ textAlign: 'center' }}>
                      {searchQuery
                        ? 'Ничего не найдено.'
                        : (activeTab === 'all'
                          ? 'Заявок пока нет. Нажмите «+ Добавить заявку».'
                          : `Нет заявок со статусом «${STATUS_LABEL[activeTab]}».`)}
                    </td>
                  </tr>
              </tbody>
            ) : virtualRequests ? (
              <VirtualTableBody viewport rowCount={filtered.length} renderRow={(i) => cachedRequestRow(filtered[i])}
                colSpan={tableColumns.length} rowHeight={72} />
            ) : (
              <tbody>{filtered.map(renderRequestRow)}</tbody>
            )}
          </table>
        </div>
      )}

      {/* Окно заявки — первым из окон: правка, итог проверки, история и загрузка файла открываются поверх него. */}
      {detail && renderWindow(detail)}

      {/* Модалка создания/редактирования заявки */}
      {showModal && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editing ? 'Редактировать заявку' : 'Добавить заявку на ДС'}</h3>
              <button
                className="modal-close"
                onClick={() => { setShowModal(false); setEditing(null) }}
                disabled={saving}
              >×</button>
            </div>
            <form onSubmit={handleSubmit}>
              <div className="form-grid">
                <div className="form-group full-width">
                  <label>Объект *</label>
                  <FilterDropdown
                    className="dcr-object-picker"
                    label=""
                    value={formData.object_id}
                    onChange={(v) => updateForm({ object_id: v })}
                    options={objects.map(o => ({ value: o.id, label: o.name, status: o.status }))}
                    searchable
                    searchPlaceholder="Поиск объекта…"
                    allLabel="Выберите объект"
                    renderOption={(o) => (
                      <span className="dcr-obj-option">
                        <span className="dcr-obj-name">{o.label}</span>
                        <span
                          className={`dcr-obj-badge ${o.status === 'warranty_service' ? 'is-go' : 'is-os'}`}
                          title={o.status === 'warranty_service' ? 'Гарантийный отдел' : 'Основное строительство'}
                        >{o.status === 'warranty_service' ? 'ГО' : 'ОС'}</span>
                      </span>
                    )}
                  />
                  <small style={{ color: 'var(--text-tertiary)', marginTop: '0.25rem', display: 'block' }}>
                    Основное строительство (ОС) и гарантийный отдел (ГО)
                  </small>
                </div>

                <div className="form-group full-width">
                  <label>Контрагент *</label>
                  <div className="cp-search-wrap">
                    <input
                      type="text"
                      className="cp-search-input"
                      placeholder="Начните вводить название или ИНН…"
                      value={cpSearch}
                      onChange={(e) => {
                        setCpSearch(e.target.value)
                        setCpDropdownOpen(true)
                        // Если пользователь чистит / правит — снимаем выбор, чтобы required снова сработал.
                        if (formData.counterparty_id) {
                          setFormData(prev => ({ ...prev, counterparty_id: '' }))
                        }
                      }}
                      onFocus={() => setCpDropdownOpen(true)}
                      onBlur={() => setTimeout(() => setCpDropdownOpen(false), 150)}
                      // Навигация клавишами: ↑/↓ — по списку, Enter — выбрать, Esc — закрыть.
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') { setCpDropdownOpen(false); return }
                        if (!cpDropdownOpen) {
                          if (e.key === 'ArrowDown') { setCpDropdownOpen(true); e.preventDefault() }
                          return
                        }
                        if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          setCpHighlight(i => Math.min(i + 1, cpVisible.length - 1))
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          setCpHighlight(i => Math.max(i - 1, 0))
                        } else if (e.key === 'Enter' && cpVisible[cpHighlight]) {
                          e.preventDefault()
                          handleSelectCp(cpVisible[cpHighlight])
                        }
                      }}
                      required={!formData.counterparty_id}
                    />
                    {cpSearch && (
                      <button
                        type="button"
                        className="cp-search-clear"
                        title="Очистить"
                        aria-label="Очистить"
                        onMouseDown={(e) => {
                          e.preventDefault()
                          setCpSearch('')
                          updateForm({ counterparty_id: '' })
                          setCpDropdownOpen(true)
                        }}
                      >×</button>
                    )}
                    {cpDropdownOpen && (
                      <div className="cp-search-dropdown">
                        {cpVisible.length === 0 ? (
                          <div className="cp-search-empty">Ничего не найдено</div>
                        ) : (
                          <>
                            {cpVisible.map((cp, i) => (
                              <button
                                type="button"
                                key={cp.id}
                                className={`cp-search-item ${cp.id === formData.counterparty_id ? 'active' : ''} ${i === cpHighlight ? 'is-highlighted' : ''}`}
                                onMouseEnter={() => setCpHighlight(i)}
                                onMouseDown={() => handleSelectCp(cp)}
                              >
                                <div className="cp-search-name">{cp.name}</div>
                                <CpSearchMeta inn={cp.inn} head={cpHeads.get(cp.id)} former={formerNameFor(formerNames, cp.id, cpSearch)} />
                              </button>
                            ))}
                            <div className="cp-search-hint">
                              {cpMatches.length > CP_SEARCH_LIMIT
                                ? `Показаны первые ${CP_SEARCH_LIMIT} из ${cpMatches.length} — уточните запрос`
                                : `Найдено: ${cpMatches.length}`}
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  {/* Выбрана одна из одноимённых компаний — какая именно, видно и после закрытия списка. */}
                  {chosenCp && cpLabel(chosenCp) !== chosenCp.name && (
                    <CpSearchMeta inn={chosenCp.inn || 'не указан'} head={cpHeads.get(chosenCp.id)} />
                  )}
                </div>

                {/* task 370: тип материала по ДС */}
                <div className="form-group full-width">
                  <label>Материал</label>
                  <select name="material_type" value={formData.material_type} onChange={handleInputChange}>
                    <option value="">— Не указан —</option>
                    {MATERIAL_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Тип ДС — под материалом, как и просили. */}
                <div className="form-group full-width">
                  <label>Тип ДС</label>
                  <select name="ds_type" value={formData.ds_type} onChange={handleInputChange}>
                    <option value="">— Не указан —</option>
                    {DS_TYPE_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Договор и номер ДС — раздельно (миграция 20261109): договор — из реестра «Договоры и ДС»,
                    единственный договор контрагента по объекту подставляется сам. */}
                {linkEnabled && (() => {
                  const choices = contracts ? contractChoicesFor(contracts, formData.counterparty_id, formData.object_id, contractParties) : []
                  const current = formData.contract_id ? contractsById.get(formData.contract_id) : null
                  return (
                    <div className="form-group">
                      <label htmlFor="dcr-form-contract">Договор</label>
                      <select
                        id="dcr-form-contract"
                        name="contract_id"
                        value={formData.contract_id}
                        onChange={handleInputChange}
                        disabled={!contracts || !formData.counterparty_id}
                      >
                        <option value="">
                          {!contracts ? 'Загрузка договоров…'
                            : !formData.counterparty_id ? '— Сначала выберите контрагента —'
                              : choices.length ? '— Не выбран —'
                                : formData.object_id ? '— У контрагента нет договоров по объекту —' : '— У контрагента нет договоров —'}
                        </option>
                        {formData.contract_id && !choices.some(c => c.id === formData.contract_id) && (
                          <option value={formData.contract_id}>
                            {current ? contractLabel(current) : 'договор не найден'}
                            {current?.object_id && formData.object_id && current.object_id !== formData.object_id ? ' · другой объект' : ''}
                          </option>
                        )}
                        {choices.map(c => (
                          <option key={c.id} value={c.id}>
                            {contractLabel(c)}{formData.object_id && !c.object_id ? ' · объект не указан' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })()}

                <div className="form-group">
                  <label htmlFor="dcr-form-dsnum">№ ДС</label>
                  <input
                    id="dcr-form-dsnum"
                    type="text"
                    name="ds_number"
                    value={formData.ds_number}
                    onChange={handleInputChange}
                    placeholder={linkEnabled ? 'например: 12' : 'например: ДС №12 / 2026-001'}
                  />
                </div>

                {/* ДС реестра договоров, в которое занесена заявка: ДС выбранного договора с тем же номером
                    подставляется само. */}
                {linkEnabled && formData.contract_id && contracts && (() => {
                  const amendments = amendmentsOf(contracts, formData.contract_id)
                  return (
                    <div className="form-group full-width">
                      <label htmlFor="dcr-form-amendment">Занесена в ДС</label>
                      <select
                        id="dcr-form-amendment"
                        name="amendment_id"
                        value={formData.amendment_id}
                        onChange={handleInputChange}
                        disabled={!amendments.length}
                      >
                        <option value="">{amendments.length ? '— Не занесена —' : '— У договора ещё нет ДС в реестре —'}</option>
                        {amendments.map(a => (
                          <option key={a.id} value={a.id}>{amendmentLabel(a)}</option>
                        ))}
                      </select>
                    </div>
                  )
                })()}

                {linkEnabled && (
                  <div className="form-group full-width">
                    <label htmlFor="dcr-form-division">Подразделение</label>
                    <select id="dcr-form-division" name="division" value={formData.division} onChange={handleInputChange}>
                      <option value="">— Не указано —</option>
                      {VOR_DIVISIONS.map(d => (
                        <option key={d.value} value={d.value}>{d.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Поля «Статус» здесь нет намеренно: новая заявка всегда идёт на
                    проверку по договору, а дальше статус двигают чипом в таблице
                    реестра — одно место управления вместо двух. */}

                {/* task 370: суммы ДС (с НДС 22%) — те же поля, что в блоке сумм реестра: «Было ПСДЦ», «ДС подрядчика»,
                    «Согласовано ДС ОСП», «Было ВОР подрядчик», «Стало ВОР ОСП». Без колонок 20270104 — только первая и третья. */}
                {(amountColumns ? AMOUNT_FIELDS : ['amount_before', 'amount_after']).map((field) => (
                  <div className="form-group" key={field}>
                    <label htmlFor={`dcr-form-${field}`}>{AMOUNT_LABEL[field]}, ₽ (с НДС 22%)</label>
                    <input
                      id={`dcr-form-${field}`}
                      type="number"
                      step="0.01"
                      inputMode="decimal"
                      name={field}
                      value={formData[field]}
                      onChange={handleInputChange}
                      placeholder="0"
                      title={AMOUNT_INPUT_HINT}
                    />
                  </div>
                ))}

                {/* task 365: ориентировочный срок согласования */}
                <div className="form-group full-width">
                  <label>Ориентировочный срок согласования</label>
                  <input
                    type="date"
                    name="expected_approval_date"
                    value={formData.expected_approval_date}
                    onChange={handleInputChange}
                  />
                </div>

                <div className="form-group full-width">
                  <label>Ответственный сотрудник</label>
                  <FilterDropdown
                    className="dcr-object-picker"
                    label=""
                    value={respUserEnabled
                      ? (formData.responsible_user_id || '')
                      : (contactRepById[formData.responsible_contact_id] || formData.responsible_contact_id || '')}
                    onChange={(v) => setFormData(prev => (respUserEnabled
                      ? { ...prev, responsible_user_id: v || '' }
                      : { ...prev, responsible_contact_id: v || '' }))}
                    options={respUserEnabled ? (editing ? respOptionsFor(editing) : respUserOptions) : responsibleOptions}
                    matchOption={matchPersonOption}
                    renderOption={renderResponsibleOption}
                    searchable
                    searchPlaceholder="Поиск сотрудника…"
                    allLabel="Не назначен"
                    triggerTitle="Ответственный сотрудник"
                  />
                </div>

                <div className="form-group full-width">
                  <label>Описание ДС</label>
                  <textarea
                    name="works_description"
                    rows="3"
                    value={formData.works_description}
                    onChange={handleInputChange}
                    placeholder="Краткое описание ДС"
                  />
                </div>

                {/* Именно type="text": у пути нет схемы, и нативная валидация
                    type="url" отклонила бы \\server\share\... */}
                <div className="form-group full-width">
                  <label>Путь к папке с документами</label>
                  <input
                    type="text"
                    name="folder_path"
                    value={formData.folder_path}
                    onChange={handleInputChange}
                    placeholder="\\su10-fs\ДС\ЖК Алия\ДС-14"
                  />
                  <small style={{ color: 'var(--text-tertiary)', marginTop: '0.25rem' }}>
                    Путь показывается в колонке «Документы» с кнопкой копирования: открыть
                    проводник по клику браузер не даёт, поэтому путь копируют и вставляют
                    в его адресную строку.
                  </small>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => { setShowModal(false); setEditing(null) }}
                  disabled={saving}
                >Отмена</button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  {saving ? 'Сохранение…' : (editing ? 'Сохранить' : 'Добавить')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Результат проверки по договору: исход, заключение юриста и файлы отчёта.
          Открывается кнопкой в колонке статуса и автоматически — при попытке
          увести заявку со стадии сверки без зафиксированного исхода. */}
      {verdictModal && (() => {
        const req = requests.find(r => r.id === verdictModal.requestId)
        if (!req) return null
        const reportDocs = (docsByReq.get(req.id) || []).filter(d => d.doc_category === 'check_report')
        const readOnly = !canEditDc || !!req.deleted_at
        return (
          <div className="modal-overlay" onClick={() => !verdictSaving && setVerdictModal(null)}>
            <div className="modal dcr-verdict-modal" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <h3>Результат проверки по договору</h3>
                  <p className="dcr-history-sub">
                    {`Заявка № ${req.requestNo} · `}
                    {req.ds_number ? `№ ДС ${req.ds_number}` : 'без № ДС'}
                    {req.objects?.name ? ` · ${req.objects.name}` : ''}
                    {req.counterparties?.name ? ` · ${cpLabel(req.counterparties)}` : ''}
                  </p>
                </div>
                <button
                  className="modal-close"
                  onClick={() => setVerdictModal(null)}
                  disabled={verdictSaving}
                  aria-label="Закрыть"
                >×</button>
              </div>

              <div className="dcr-verdict-body">
                {verdictModal.nextStatus && (
                  <div className="dcr-verdict-note">
                    Чтобы перевести заявку в «{STATUS_LABEL[verdictModal.nextStatus]}», зафиксируйте итог сверки:
                    иначе по заявке не останется следа, чем закончилась проверка.
                  </div>
                )}

                <div className="dcr-verdict-field">
                  <label className="dcr-verdict-label">Исход проверки *</label>
                  <div className="dcr-verdict-options">
                    {CHECK_STATUS_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`dcr-verdict-option ${opt.className}${verdictModal.verdict === opt.value ? ' is-active' : ''}`}
                        onClick={() => setVerdictModal(prev => ({ ...prev, verdict: opt.value }))}
                        disabled={readOnly || verdictSaving}
                        aria-pressed={verdictModal.verdict === opt.value}
                      >{opt.label}</button>
                    ))}
                  </div>
                </div>

                <div className="dcr-verdict-field">
                  <label className="dcr-verdict-label" htmlFor="dcr-verdict-notes">Заключение</label>
                  {/* Обычная управляемая textarea: AutoGrowTextarea работает на
                      defaultValue/onInput и для формы с черновиком не подходит. */}
                  <textarea
                    id="dcr-verdict-notes"
                    className="dcr-verdict-textarea"
                    rows={4}
                    value={verdictModal.notes}
                    onChange={(e) => setVerdictModal(prev => ({ ...prev, notes: e.target.value }))}
                    placeholder="Что проверено, какие расхождения с договором найдены, что нужно исправить"
                    // После конфликта набранное не выключается, а только не правится: его надо выделить и скопировать.
                    readOnly={readOnly}
                    disabled={(readOnly && !verdictModal.conflict) || verdictSaving}
                  />
                </div>

                <div className="dcr-verdict-field">
                  <label className="dcr-verdict-label">Файлы результата</label>
                  {reportDocs.length > 0 ? (
                    <div className="dcr-doc-chips">{reportDocs.map(d => renderDocChip(d))}</div>
                  ) : (
                    <p className="dcr-verdict-empty">Файлы не приложены.</p>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      className="dcr-doc-add dcr-doc-add-final"
                      onClick={() => handleDocPick(req.id, 'check_report')}
                      title="Приложить отчёт, заключение или сравнительную таблицу"
                    >+ Файл результата</button>
                  )}
                  <p className="dcr-verdict-hint">
                    Те же файлы видны в колонке «Документы» в блоке «Отчёт по документам».
                  </p>
                </div>

                {(req.checked_by_name || req.checked_at) && (
                  <div className="dcr-verdict-signature">
                    Проверил: <strong>{req.checked_by_name || 'без имени'}</strong>
                    {req.checked_at ? ` · ${formatDateTime(req.checked_at)}` : ''}
                  </div>
                )}
              </div>

              {/* Вне прокручиваемого тела: повторное сохранение после конфликта — только с этим перед глазами. */}
              {verdictModal.conflict && (req.check_status !== verdictModal.opened.check_status
                || (req.check_result_notes ?? null) !== verdictModal.opened.check_result_notes
                || new Date(req.checked_at || 0).getTime() !== new Date(verdictModal.opened.checked_at || 0).getTime()) && (
                <div className="dcr-verdict-note dcr-verdict-current">
                  Сейчас в заявке: <strong>{CHECK_STATUS_LABEL[req.check_status || 'not_checked']}</strong>
                  {' — '}<span style={{ whiteSpace: 'pre-wrap' }}>{req.check_result_notes || 'без заключения'}</span>
                  <div>{req.checked_by_name || 'без имени'}{req.checked_at ? ` · ${formatDateTime(req.checked_at)}` : ''}</div>
                </div>
              )}

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setVerdictModal(null)}
                  disabled={verdictSaving}
                >{readOnly ? 'Закрыть' : 'Отмена'}</button>
                {!readOnly && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={handleSaveVerdict}
                    disabled={verdictSaving || !verdictModal.verdict}
                  >
                    {verdictSaving
                      ? 'Сохранение…'
                      : verdictModal.nextStatus
                        ? `Сохранить и перевести в «${STATUS_LABEL[verdictModal.nextStatus]}»`
                        : 'Сохранить'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      })()}

      {previewDoc && (
        <S3DocumentPreview doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      )}

      {mdPreview && (
        <DocCheckMdPreview
          sourceId={mdPreview.doc.id} name={mdPreview.name} note={mdPreview.note} opener={mdPreview.opener}
          onClose={() => setMdPreview(null)} onDownload={mdPreview.onDownload} onMissing={mdPreview.onMissing}
        />
      )}

      {showSectionDocs && (
        <DcRequestDocsModal onClose={() => setShowSectionDocs(false)} canEditTemplates={isAdmin} />
      )}

      {/* История изменений заявки. Только чтение; закрывается крестиком/«Закрыть». */}
      {historyFor && (
        <div className="modal-overlay">
          <div className="modal dcr-history-modal">
            <div className="modal-header">
              <div>
                <h3>История изменений</h3>
                <p className="dcr-history-sub">
                  {`Заявка № ${historyFor.requestNo} · `}
                  {historyFor.ds_number ? `№ ДС ${historyFor.ds_number}` : 'без № ДС'}
                  {historyFor.objects?.name ? ` · ${historyFor.objects.name}` : ''}
                </p>
              </div>
              <button className="modal-close" onClick={() => setHistoryFor(null)} aria-label="Закрыть">×</button>
            </div>
            <div className="dcr-history-body">
              {historyLoading ? (
                <div className="loading">Загрузка...</div>
              ) : historyRows.length === 0 ? (
                <div className="dcr-history-empty">
                  <p>Записей нет.</p>
                  <p className="dcr-history-hint">
                    История ведётся с момента подключения этой функции — более ранние изменения
                    не фиксировались.
                  </p>
                </div>
              ) : (
                <ul className="audit-list">
                  {historyRows.map(ev => (
                    <li key={ev.id} className="audit-item">
                      <div className="audit-meta">
                        <span className="audit-type">{EVENT_LABEL[ev.event_type] || ev.event_type}</span>
                        <span className="audit-date">{formatDateTime(ev.changed_at)}</span>
                      </div>
                      <div className="audit-desc">{ev.description || '—'}</div>
                      <div className="audit-who">
                        {ev.changed_by_name || 'без имени'}
                        {ev.changed_by_role ? ` (${ev.changed_by_role})` : ''}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setHistoryFor(null)}>Закрыть</button>
            </div>
          </div>
        </div>
      )}

      {/* task 324: модалка редактирования ссылки на общую таблицу с отделами */}
      {showLinkModal && (
        <div className="modal-overlay" onClick={() => setShowLinkModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px' }}>
            <div className="modal-header">
              <h3>{externalLink ? 'Изменить ссылку на общую таблицу' : 'Указать ссылку на общую таблицу'}</h3>
              <button className="modal-close" onClick={() => setShowLinkModal(false)}>×</button>
            </div>
            <form onSubmit={saveExternalLink}>
              <div className="form-grid">
                <div className="form-group full-width">
                  <label>URL общей таблицы отделов</label>
                  <input
                    type="url"
                    value={linkInput}
                    onChange={(e) => setLinkInput(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/…"
                    autoFocus
                  />
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '0.375rem' }}>
                    Оставьте поле пустым, чтобы удалить ссылку.
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setShowLinkModal(false)}>
                  Отмена
                </button>
                <button type="submit" className="btn-primary">Сохранить</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Модалка загрузки документа */}
      {docUpload && (
        <div
          className="modal-overlay"
          onClick={() => !docUploadBusy && setDocUpload(null)}
        >
          <div className="modal dcr-doc-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{docUpload.category === 'final'
                ? 'Загрузка итогового документа'
                : docUpload.category === 'check_report' ? 'Загрузка отчёта по документам' : 'Загрузка документа'}</h3>
              <button
                className="modal-close"
                onClick={() => !docUploadBusy && setDocUpload(null)}
                disabled={docUploadBusy}
              >×</button>
            </div>
            <div className="dcr-doc-modal-body">
              <div className="dcr-doc-modal-file">
                <span className="dcr-doc-modal-icon" aria-hidden>📄</span>
                <div className="dcr-doc-modal-fileinfo">
                  <span className="dcr-doc-modal-filename" title={docUpload.file.name}>
                    {docUpload.file.name}
                  </span>
                  <span className="dcr-doc-modal-filesize">{formatBytes(docUpload.file.size)}</span>
                </div>
              </div>
              <label className="dcr-doc-modal-field">
                <span>Описание документа (опционально)</span>
                <textarea
                  rows="3"
                  value={docUpload.description}
                  onChange={(e) => setDocUpload(s => s ? { ...s, description: e.target.value } : s)}
                  placeholder="Кратко — что внутри файла"
                  autoFocus
                />
              </label>
            </div>
            <div className="dcr-doc-modal-footer">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setDocUpload(null)}
                disabled={docUploadBusy}
              >Отмена</button>
              <button
                type="button"
                className="btn-primary"
                onClick={handleDocUploadConfirm}
                disabled={docUploadBusy}
              >{docUploadBusy ? 'Загрузка…' : 'Загрузить'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  )
}

export default DcRequestsPage
