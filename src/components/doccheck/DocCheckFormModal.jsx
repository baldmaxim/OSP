import { useMemo, useRef, useState } from 'react'
import FilterDropdown from '../FilterDropdown'
import ContractNumberField from './ContractNumberField'
import DocCheckLabelsInput from './DocCheckLabelsInput'
import renderCounterpartyOption from './DocCheckCounterpartyOption'
import PaperclipIcon from '../icons/PaperclipIcon'
import { IconTrash } from '../icons/ActionIcons'
import { IconObject, IconUser } from '../icons/ToolbarIcons'
import { serverNumbering } from '../../api/contractNumbers'
import { useNextContractNumber } from '../../hooks/useNextContractNumber'
import { loadNumberCounters } from '../../services/contractNumbering'
import { manualNumberWarnings } from '../../utils/contractNumbering'
import { safeHttpUrl } from '../../utils/publicTenders'
import { filterCounterpartyOptions } from '../../utils/counterpartyPicker'
import { ownObjectChoice } from '../../utils/ownObjectChoice'
import { tenderChoices, tenderOptionLabel } from '../../utils/contractTender'
import {
  DOC_CHECK_CONCEPT_CATEGORY,
  DOC_CHECK_STATUS_LABEL,
  CONCLUDE_DP,
  DEFAULT_DOC_TYPE,
  DOC_TYPE_GROUPS,
  DOC_TYPE_LABEL,
  MAX_CREATOR_NAME,
  assigneeIdsToSave,
  assigneeStaffOptions,
  createdFieldsPatch,
  isArchivedDocType,
  isConclusion,
  isDpConclusion,
  normalizeLabels,
  shownAssigneeIds,
  toDateTimeInput,
} from '../../utils/docCheckHelpers'
import '../requests/requestWindow.css'
import './DocCheckFormModal.css'

// Форма заявки на проверку ДП/ДС.
//
// Объект и контрагент вводятся руками и НЕ привязаны к реестру «Договоры и ДС»:
// проверка идёт как раз до того, как договор туда заводят, поэтому выбирать
// там нечего. Контрагента может не быть (заявка по письму) — тогда нужно
// примечание: по нему заявку находят поиском и понимают в окне (на карточке доски его нет, 29.12.2026).
//
// Контрагента ищут по названию, ИНН и постоянному номеру реестра контрагентов (06.11.2026; правила — utils/counterpartyPicker.js,
// опции собирает страница: counterpartyOptions).
//
// Статуса в форме нет: новая заявка встаёт в колонку, где нажали «+ Добавить
// заявку» (по кнопке в шапке — в «Новые заявки»), дальше её двигают по доске.
// Исполнители, срок и метки — только в правке заявки (29.12.2026, решение
// пользователя: при создании их нет ни у кого) и при колонках 20261113 (hasBoardFields).
// Ссылки на письмо при создании нет (11.11.2026, решение пользователя); у прежней заявки, где она стоит, поле остаётся в
// правке — поправить или убрать (колонки 20261124, hasCardFields). Исполнителем выбирают только юриста ОСП. Дату
// создания и автора заявки меняет только администратор, у созданной заявки (canEditCreated).
//
// Объект новой заявки у сотрудника, привязанного к объектам в «Ролях» (ownObjects — его объекты; null — читаются; undefined —
// привязки нет): один — стоит серым, несколько — выбор обязателен (ownObjectChoice, как в «Заявке на заключение ДП»; без объекта
// такую заявку не примет и база). creatorOnly — право только создавать (20270102, руководитель строительства, экономист объекта):
// исполнителей, срок и метки ставит отдел (база их у автора снимает), а подающему сразу — файлы, двумя
// частями, как «Документы» в окне заявки: понятийное соглашение и документы на проверку. После создания автор их не меняет.
//
// Тип — шесть кнопок в двух группах (29.12.2026, решение владельца). Архивных (ДП, ДС, «Заключение ДП») среди кнопок нет: у прежней
// заявки такой тип назван строкой под группами, его можно оставить или заменить новым; назначить его не даст и база.
//
// «Заключение: договор подряда»: у подающего понятийное соглашение обязательно — как было в разделе «Заявка на заключение
// ДП» (там его держала база при подаче; здесь строка рождается раньше файлов, поэтому держит форма), контрагент и примечание —
// нет. У заключения договора реализации и прочих понятийное — по желанию (29.12.2026), зато нужен контрагент или примечание.
// fixedType — тип задан заранее и не меняется (кнопка «+ Заявка на заключение ДП» в «Реестре по договорам»).
//
// Тендер заключения договора подряда (19.11.2026, решение пользователя: привязка к тендеру есть, но необязательна; колонка 20270221 —
// hasTenderField): и у подающего при создании, и у отдела в правке. Выбор — как в форме договора (tenderChoices): тендеры объекта
// заявки без тендеров на материалы. Выбранный тендер подставляет объект и победителя, если они ещё не указаны. tenders — список
// для выбора (null — загружается; tendersFailed — не загрузился: поле видно, выбрать нельзя). У других типов заявки тендера нет.
//
// Номер договора у заключения договора подряда (30.12.2026, решение владельца; только со своей базой — serverNumbering): выбран объект —
// сервер подставляет его следующий номер, сменили объект — номер сменился. Вписать свой может только администратор (canEditNumber):
// номер не того объекта, не по порядку или уже выдававшийся — после подтверждения, как в форме договора; сменили объект — вписанный сброшен.
// Номер никто не держит: пока форму заполняли, он мог уйти другому договору — тогда сохранение возьмёт следующий (onSave получает
// { autoNumber: true }; запись не прошла — возвращает false). У созданной заявки номер только показан: договор
// уже есть, номер меняют в «Реестре по договорам».
// У остальных типов — прежние «Номер документа» и «Дата документа»: номер стоит в самом документе.

const EMPTY = {
  object_id: '', counterparty_id: '', doc_type: DEFAULT_DOC_TYPE, doc_number: '', doc_date: '', notes: '',
  assignee_ids: [], due_date: '', labels: [], email_link: '', tender_id: '',
}

// Файл, брошенный мимо частей с файлами, браузер не открывает вместо страницы: набранная форма не теряется. Части ловят файл
// раньше (preventDefault), им это не мешает.
const withFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
const blockStrayDrop = {
  onDragOver: (e) => { if (withFiles(e) && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer.dropEffect = 'none' } },
  onDrop: (e) => { if (withFiles(e) && !e.defaultPrevented) e.preventDefault() },
}

// Файлы новой заявки: уходят на сервер вместе с ней (строки ещё нет).
function StagedFiles({ id, label, hint, testId, files, onFiles, required = false }) {
  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const add = (list) => {
    const known = new Set(files.map((f) => `${f.name}:${f.size}`))
    onFiles([...files, ...Array.from(list || []).filter((f) => !known.has(`${f.name}:${f.size}`))])
  }
  return (
    <div className="dc-form-row">
      <span className="dc-form-label" id={`${id}-label`}>{label}{required && <b className="dc-form-req" title="Обязательно"> *</b>}</span>
      <div
        className={`dc-drop${dragging ? ' is-over' : ''}${required && !files.length ? ' is-required' : ''}`}
        data-testid={testId}
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false) }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); add(e.dataTransfer?.files) }}
      >
        {files.map((file) => (
          <div key={`${file.name}:${file.size}`} className="dc-drop-file">
            <PaperclipIcon size={14} />
            <span className="dc-drop-name" title={file.name}>{file.name}</span>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label={`Убрать ${file.name}`}
              title="Убрать"
              onClick={() => onFiles(files.filter((f) => f !== file))}
            ><IconTrash size={14} /></button>
          </div>
        ))}
        <button type="button" className="dc-drop-add" aria-labelledby={`${id}-label`} onClick={() => inputRef.current?.click()}>
          {files.length ? '+ ещё файл' : 'Выбрать файл'}
        </button>
        <span className="dc-drop-hint">{hint}</span>
        <input ref={inputRef} type="file" hidden multiple onChange={(e) => { add(e.target.files); e.target.value = '' }} />
      </div>
    </div>
  )
}

export default function DocCheckFormModal({
  request, status, objects, counterpartyOptions, employees, labelSuggestions,
  hasBoardFields, hasCardFields, canEditCreated, canEditNumber = canEditCreated, creatorOnly = false, ownObjects, ownObjectsFailed = false, fixedType = null,
  hasTenderField = false, tenders = null, tendersFailed = false,
  onSave, onClose,
}) {
  const [form, setForm] = useState(() => (request
    ? {
      object_id: request.object_id || '',
      counterparty_id: request.counterparty_id || '',
      doc_type: request.doc_type || DEFAULT_DOC_TYPE,
      doc_number: request.doc_number || '',
      doc_date: request.doc_date || '',
      notes: request.notes || '',
      assignee_ids: shownAssigneeIds(request, employees),
      due_date: request.due_date || '',
      labels: request.labels || [],
      email_link: request.email_link || '',
      tender_id: request.tender_id || '',
      created_at: toDateTimeInput(request.created_at),
      created_by_name: request.created_by_name || '',
    }
    : { ...EMPTY, doc_type: fixedType || EMPTY.doc_type }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conceptFiles, setConceptFiles] = useState([])
  const [files, setFiles] = useState([])
  const [typedNumber, setTypedNumber] = useState(null) // номер договора, вписанный администратором: { objectId, value }; null — подставленный
  const set = (patch) => { setForm(f => ({ ...f, ...patch })); setError('') }
  // Без этих полей вставка их не шлёт — в базе они берут значения по умолчанию.
  const showWorkFields = !!request && hasBoardFields && !creatorOnly
  // Ссылка на письмо — только в правке заявки, где она уже стоит (при создании её не вводят).
  const showEmailLink = hasCardFields && !!request?.email_link
  const ownChoice = !request && ownObjects !== undefined
    ? ownObjectChoice({ ownObjects, failed: ownObjectsFailed, objectId: form.object_id })
    : null
  const ownPick = ownChoice && !(ownObjects && ownObjects.length === 0)
  const conclusion = isConclusion(form)
  const dpConclusion = isDpConclusion(form)
  // Архивный тип, с которым открыли заявку: пока его не заменили, запись его не меняет.
  const archivedType = request && isArchivedDocType(request.doc_type) ? request.doc_type : null
  // Файлы при создании — у подающего (право только создавать); понятийное соглашение договора подряда — обязательно.
  const stagedFiles = creatorOnly && !request
  const conceptRequired = stagedFiles && dpConclusion
  // Подающий заявку на заключение номера и даты договора ещё не знает (договора нет) — их вносит отдел в правке заявки,
  // как в прежней короткой форме «Заявки на заключение ДП» (понятийка, документы, примечание).
  const showDocFields = !(stagedFiles && conclusion)
  // Номер договора подряда: numbered — его ведёт сервер; settled — заявка уже была заключением, её номер здесь только показан.
  const numbered = dpConclusion && serverNumbering()
  const settled = numbered && !!request && isDpConclusion(request)

  const showTender = hasTenderField && dpConclusion
  const tenderObjectId = (ownChoice ? ownChoice.objectId : form.object_id) || ''
  // Вписанный номер — для того объекта, при котором его вписали: сменили объект — ряд номеров другой, вписанный сброшен.
  const typedElsewhere = !!typedNumber?.objectId && typedNumber.objectId !== tenderObjectId
  if (typedElsewhere) setTypedNumber(null)
  const ownNumber = typedNumber && !typedElsewhere ? typedNumber.value : null
  const nextNumber = useNextContractNumber({ objectId: tenderObjectId, requestId: request?.id || null, enabled: numbered && !settled })
  const tenderOptions = useMemo(() => {
    if (!showTender || !tenders) return []
    return [
      ...(form.tender_id ? [{ value: '', label: '— Без тендера —' }] : []),
      ...tenderChoices(tenders, { objectId: tenderObjectId, selectedId: form.tender_id })
        .map(t => ({ value: t.id, label: tenderOptionLabel(t) })),
    ]
  }, [showTender, tenders, tenderObjectId, form.tender_id])
  // Тендер подставляет объект (если его выбирают здесь и он ещё пуст) и победителя (если контрагент не выбран и он есть в списке).
  const pickTender = (id) => {
    const t = id ? (tenders || []).find(x => x.id === id) : null
    const patch = { tender_id: id || '' }
    if (t?.object_id && !form.object_id && !ownPick && objects.some(o => o.id === t.object_id)) patch.object_id = t.object_id
    if (t?.winner_counterparty_id && !form.counterparty_id && counterpartyOptions.some(o => o.value === t.winner_counterparty_id)) {
      patch.counterparty_id = t.winner_counterparty_id
    }
    set(patch)
  }

  // Номер, вписанный администратором: что в нём не так — одним вопросом. Счётчики не прочитались — вопроса нет, занятый номер сервер
  // всё равно не примет.
  const confirmOwnNumber = async () => {
    const number = (ownNumber || '').trim()
    if (!number) return true
    const offered = await nextNumber.settle()
    if (number === offered.number) return true
    const { counters, supported } = await loadNumberCounters().catch(() => ({ supported: false }))
    if (!supported) return true
    const object = { name: objects.find(o => o.id === tenderObjectId)?.name || '', contract_code: offered.code }
    const warnings = manualNumberWarnings({ number, object, counters })
    return !warnings.length || window.confirm(`Номер ${number}:\n\n${warnings.map(w => `• ${w}`).join('\n')}\n\nСохранить с этим номером?`)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (ownChoice?.problem) {
      setError(ownChoice.problem[0].toUpperCase() + ownChoice.problem.slice(1))
      return
    }
    if (conceptRequired && !conceptFiles.length) {
      setError('Приложите понятийное соглашение — без него заявку на заключение договора подряда не подать')
      return
    }
    if (!dpConclusion && !form.counterparty_id && !form.notes.trim()) {
      setError('Укажите контрагента или опишите заявку в примечании')
      return
    }
    const emailLink = form.email_link.trim()
    if (showEmailLink && emailLink && !safeHttpUrl(emailLink)) {
      setError('Ссылка на письмо — адрес вида https://…')
      return
    }
    const created = request && canEditCreated ? createdFieldsPatch(request, form.created_at, form.created_by_name) : { patch: {} }
    if (created.error) {
      setError(created.error)
      return
    }
    setSaving(true)
    try {
      // Подставленный номер мог ещё не прийти: ждём, не пришёл — спрашиваем ещё раз. Без номера — только с согласия: заявка важнее.
      let offered = nextNumber
      if (numbered && !settled && ownNumber == null) {
        offered = await nextNumber.settle()
        if (offered.state === 'failed') offered = await nextNumber.reload()
        if (offered.state === 'failed'
          && !window.confirm(`Номер договора получить не удалось: ${offered.error.replace(/\.$/, '')}.\n\nСохранить заявку без номера?`)) return
      } else if (numbered && !settled && !await confirmOwnNumber()) return
      const payload = {
        object_id: (ownChoice ? ownChoice.objectId : form.object_id) || null,
        counterparty_id: form.counterparty_id || null,
        doc_type: form.doc_type,
        doc_number: form.doc_number.trim() || null,
        doc_date: form.doc_date || null,
        notes: form.notes.trim() || null,
      }
      if (showWorkFields) {
        Object.assign(payload, {
          assignee_ids: assigneeIdsToSave(request?.assignee_ids, form.assignee_ids, employees),
          due_date: form.due_date || null,
          labels: normalizeLabels(form.labels),
        })
      }
      if (showEmailLink) {
        payload.email_link = emailLink || null
      }
      // Тендер — только у заключения договора подряда; сменили тип — привязка снимается. Без колонки (до 20270221) не пишется вовсе.
      if (hasTenderField) {
        payload.tender_id = dpConclusion ? (form.tender_id || null) : null
      }
      Object.assign(payload, created.patch)
      if (settled || (numbered && offered.reason === 'has_contract')) delete payload.doc_number
      else if (numbered) payload.doc_number = (ownNumber ?? offered.number).trim() || null
      const staged = stagedFiles
        ? [...conceptFiles.map(file => ({ file, category: DOC_CHECK_CONCEPT_CATEGORY })), ...files.map(file => ({ file, category: null }))]
        : []
      const saved = await onSave(payload, staged, { autoNumber: numbered && ownNumber == null && !!payload.doc_number })
      // Запись не прошла, форма осталась открытой: номер мог уйти — спрашиваем свежий.
      if (saved === false && numbered && !settled) nextNumber.reload()
    } finally {
      setSaving(false)
    }
  }

  // Кого подсказать в «Кто создал»: любой сотрудник, не только юрист. Ввод свободный: автор мог уже уйти из компании.
  const creatorNames = [...new Set([...employees.values()].map(e => e.display_name || e.full_name || e.email).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ru'))

  return (
    // Щелчок мимо окна форму не закрывает: введённое и выбранные файлы пропали бы. Закрывают «×» и «Отмена».
    <div className="modal-overlay" {...blockStrayDrop}>
      <div className="modal dc-form-modal" role="dialog" aria-modal="true" aria-label={request ? 'Изменить заявку' : 'Новая заявка'} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>{request ? 'Изменить заявку' : fixedType === CONCLUDE_DP ? 'Заявка на заключение ДП' : 'Новая заявка на проверку'}</h3>
            {!request && status && (
              <p className="dc-detail-sub">Колонка: {DOC_CHECK_STATUS_LABEL[status] || status}</p>
            )}
          </div>
          <button className="modal-close" onClick={onClose} disabled={saving} aria-label="Закрыть">×</button>
        </div>

        <form className="dc-form" onSubmit={handleSubmit}>
          {!fixedType && (
            <div className="dc-form-row">
              <span className="dc-form-label">Тип документа</span>
              <div className="dc-type-groups">
                {DOC_TYPE_GROUPS.map(g => (
                  <div key={g.key} className={`dc-type-group is-${g.key}`} role="group" aria-labelledby={`dc-type-${g.key}`}>
                    <span className="dc-type-group-name" id={`dc-type-${g.key}`}>{g.label}</span>
                    {g.types.map(t => (
                      <button
                        key={t.value}
                        type="button"
                        className={`dc-type-opt${form.doc_type === t.value ? ' is-active' : ''}`}
                        aria-pressed={form.doc_type === t.value}
                        onClick={() => set({ doc_type: t.value })}
                        title={t.title}
                      >
                        {t.name}{t.hint && <small> ({t.hint})</small>}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              {archivedType && (
                <p className="dc-type-archived" role="note">
                  {form.doc_type === archivedType
                    ? <>Сейчас стоит архивный тип «{DOC_TYPE_LABEL[archivedType]}». Его можно оставить или заменить новым.</>
                    : <>Архивный тип «{DOC_TYPE_LABEL[archivedType]}» будет заменён. После сохранения вернуть его нельзя.</>}
                </p>
              )}
            </div>
          )}

          {showDocFields && !numbered && (
          <div className="dc-form-grid">
            <div className="dc-form-row">
              <label htmlFor="dc-num">Номер документа</label>
              <input
                id="dc-num"
                type="text"
                value={form.doc_number}
                onChange={(e) => set({ doc_number: e.target.value })}
                placeholder="СУ-10-001"
              />
            </div>
            <div className="dc-form-row">
              <label htmlFor="dc-date">Дата документа</label>
              <input
                id="dc-date"
                type="date"
                value={form.doc_date}
                onChange={(e) => set({ doc_date: e.target.value })}
              />
            </div>
          </div>
          )}

          <div className="dc-form-grid">
            <div className="dc-form-row">
              <span className="dc-form-label">Контрагент</span>
              <FilterDropdown
                label=""
                searchable
                searchPlaceholder="Название, ИНН или №"
                allLabel="Не выбран"
                icon={<IconUser size={15} />}
                value={form.counterparty_id}
                onChange={(v) => set({ counterparty_id: v || '' })}
                options={counterpartyOptions}
                filterOptions={filterCounterpartyOptions}
                renderOption={renderCounterpartyOption}
              />
            </div>
            {ownPick ? (
              <div className="dc-form-row">
                <label htmlFor="dc-own-object">Объект{!ownChoice.single && <b className="dc-form-req" title="Обязательно"> *</b>}</label>
                {ownChoice.single ? (
                  <select id="dc-own-object" className="dc-form-select" value={ownChoice.single.id} disabled title="Ваш объект в «Ролях» — выбирать не нужно">
                    <option value={ownChoice.single.id}>{ownChoice.single.name}</option>
                  </select>
                ) : ownObjects?.length ? (
                  <select id="dc-own-object" className="dc-form-select" value={ownChoice.objectId} onChange={(e) => set({ object_id: e.target.value })}>
                    <option value="">— Выберите объект —</option>
                    {ownObjects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                ) : (
                  <select id="dc-own-object" className="dc-form-select" value="" disabled>
                    <option value="">{ownObjectsFailed ? 'Объекты не загрузились' : 'Загрузка объектов…'}</option>
                  </select>
                )}
              </div>
            ) : (
              <div className="dc-form-row">
                <span className="dc-form-label">Объект</span>
                <FilterDropdown
                  label=""
                  searchable
                  searchPlaceholder="Поиск объекта…"
                  allLabel="Не выбран"
                  icon={<IconObject size={15} />}
                  value={form.object_id}
                  onChange={(v) => set({ object_id: v || '' })}
                  options={objects.map(o => ({ value: o.id, label: o.name }))}
                />
              </div>
            )}
          </div>

          {numbered && (
            <div className={showDocFields ? 'dc-form-grid' : undefined}>
              <ContractNumberField
                next={nextNumber}
                canEdit={canEditNumber}
                value={ownNumber}
                onChange={(v) => { setTypedNumber(v == null ? null : { objectId: tenderObjectId, value: v }); setError('') }}
                fixed={settled ? request.doc_number || '' : undefined}
              />
              {showDocFields && (
                <div className="dc-form-row">
                  <label htmlFor="dc-date">Дата документа</label>
                  <input id="dc-date" type="date" value={form.doc_date} onChange={(e) => set({ doc_date: e.target.value })} />
                </div>
              )}
            </div>
          )}

          {showTender && (
            <div className="dc-form-row" data-testid="dc-tender">
              <span className="dc-form-label">Тендер (необязательно)</span>
              <FilterDropdown
                label=""
                searchable
                searchPlaceholder="Номер или описание тендера…"
                allLabel={tenders ? '— Без тендера —' : tendersFailed ? 'Тендеры не загрузились' : 'Загрузка тендеров…'}
                value={form.tender_id}
                onChange={(v) => pickTender(v || '')}
                options={tenderOptions}
                disabled={!tenders}
              />
            </div>
          )}

          <div className="dc-form-row">
            <label htmlFor="dc-notes">Примечание</label>
            <textarea
              id="dc-notes"
              rows={3}
              value={form.notes}
              onChange={(e) => set({ notes: e.target.value })}
              placeholder={dpConclusion
                ? 'Причина: какой подрядчик, на какие работы'
                : conclusion ? 'С кем договор и на что' : 'Что проверить, что запросили и у кого'}
            />
          </div>

          {showEmailLink && (
            <div className="dc-form-row">
              <label htmlFor="dc-email-link">Ссылка на письмо</label>
              <input
                id="dc-email-link"
                type="text"
                inputMode="url"
                value={form.email_link}
                onChange={(e) => set({ email_link: e.target.value })}
                placeholder="https://…"
              />
            </div>
          )}

          {stagedFiles && (
            <>
              <StagedFiles
                id="dc-concept-files"
                label="Понятийное соглашение"
                required={conceptRequired}
                hint={conceptRequired ? 'Обязательно. Можно перетащить сюда.' : 'Если есть. Можно перетащить сюда.'}
                testId="dc-concept-files"
                files={conceptFiles}
                onFiles={(list) => { setConceptFiles(list); setError('') }}
              />
              <StagedFiles
                id="dc-files"
                label={conclusion ? 'Документы' : 'Документы на проверку'}
                hint={conclusion
                  ? 'Если есть: проект договора, приложения. Можно перетащить сюда. Пока заявка в «Новых», файлы можно добавить и удалить в её окне.'
                  : 'Договор или доп. соглашение, приложения. Можно перетащить сюда. Пока заявка в «Новых», файлы можно добавить и удалить в её окне.'}
                testId="dc-files"
                files={files}
                onFiles={setFiles}
              />
            </>
          )}

          {showWorkFields && (
            <>
              <div className="dc-form-grid">
                <div className="dc-form-row">
                  <span className="dc-form-label">Исполнители</span>
                  <FilterDropdown
                    label=""
                    multiple
                    searchable
                    searchPlaceholder="Поиск юриста…"
                    allLabel="Не назначены"
                    icon={<IconUser size={15} />}
                    value={form.assignee_ids}
                    onChange={(v) => set({ assignee_ids: v })}
                    options={assigneeStaffOptions(employees)}
                    className="dc-form-assignees"
                  />
                </div>
                <div className="dc-form-row">
                  <label htmlFor="dc-due">Срок</label>
                  <input
                    id="dc-due"
                    type="date"
                    value={form.due_date}
                    onChange={(e) => set({ due_date: e.target.value })}
                  />
                </div>
              </div>

              <div className="dc-form-row">
                <span className="dc-form-label">Метки</span>
                <DocCheckLabelsInput
                  value={form.labels}
                  onChange={(labels) => set({ labels })}
                  suggestions={labelSuggestions}
                />
              </div>
            </>
          )}

          {request && canEditCreated && (
            <div className="dc-form-admin">
              <p className="dc-form-admin-title">Создание заявки — меняет только администратор</p>
              <div className="dc-form-grid">
                <div className="dc-form-row">
                  <label htmlFor="dc-created-at">Дата создания</label>
                  <input
                    id="dc-created-at"
                    type="datetime-local"
                    value={form.created_at}
                    onChange={(e) => set({ created_at: e.target.value })}
                  />
                </div>
                <div className="dc-form-row">
                  <label htmlFor="dc-created-by">Кто создал</label>
                  <input
                    id="dc-created-by"
                    type="text"
                    list="dc-created-by-names"
                    maxLength={MAX_CREATOR_NAME}
                    value={form.created_by_name}
                    onChange={(e) => set({ created_by_name: e.target.value })}
                    placeholder="ФИО"
                  />
                  <datalist id="dc-created-by-names">
                    {creatorNames.map(name => <option key={name} value={name} />)}
                  </datalist>
                </div>
              </div>
            </div>
          )}

          {error && <p className="dc-form-error" role="alert">{error}</p>}

          <div className="dc-form-actions">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Отмена</button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? 'Сохранение…' : (request ? 'Сохранить' : 'Создать заявку')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
