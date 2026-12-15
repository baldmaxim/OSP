import { useState, useEffect, useMemo, useRef } from 'react'
import * as XLSX from 'xlsx'
import { db } from '../api'
import {
  parseByPosition,
  parseByAggregate,
  getColumnPreviews,
  mergeAggregateRecords,
  detectColumnsFromHeader,
  buildDisplayNumberMap,
} from '../utils/parseProposalExcel'
import { addProposalFile } from '../services/tenderProposalFiles'
import { replaceTenderProposal } from '../services/tenderEstimate'
import { isCurrentEstimateRow, estimateDocName, currentEstimateVersionId, estimateVersionLabel } from '../utils/tenderEstimateVersions'

// task 346: модалка загрузки одного КП.
// Поток: выбрать (контрагент, ВОР, формат) → файл → лист/диапазон + column-mapping
// → preview → атомарно заменить КП на выбранный текущий ВОР.

const COLUMN_COUNT = 26

// task 348: добавлены опциональные code/name — позволяют парсеру корректно
// обрабатывать материалы (у них в Excel часто нет №) и сверять наименование.
const A_FIELDS = [
  { key: 'num',           label: '№ п/п',           default: 0 },
  { key: 'code',          label: 'КОД (Р/мат.)',    default: 1 },
  { key: 'name',          label: 'Наименование',    default: 2 },
  { key: 'priceMaterial', label: 'Цена материалов', default: 6 },
  { key: 'priceWork',     label: 'Цена работ',      default: 7 },
  { key: 'note',          label: 'Примечание',      default: null },
  // Скрытый якорь из шаблона, выгруженного из ОСП (столбец «ID (не изменять)»).
  // Если задан — матчинг идёт точно по нему, без угадывания № и сдвига строк.
  { key: 'anchor',        label: 'Якорь ID (шаблон ОСП)', default: null },
]
const A_DEFAULTS = Object.fromEntries(A_FIELDS.map(f => [f.key, f.default]))

const B_FIELDS = [
  { key: 'name',  label: 'Наименование', default: 0 },
  { key: 'unit',  label: 'Ед. изм.',     default: 1 },
  { key: 'price', label: 'Цена за ед.',  default: 2 },
  { key: 'kind',  label: 'Тип (мат/раб)', default: null },
]
const B_DEFAULTS = Object.fromEntries(B_FIELDS.map(f => [f.key, f.default]))

function loadMap(key, defaults) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return { ...defaults }
    const parsed = JSON.parse(raw)
    const out = { ...defaults }
    for (const k of Object.keys(defaults)) {
      const v = parsed[k]
      if (v === null) out[k] = null
      else if (Number.isInteger(v) && v >= 0 && v < COLUMN_COUNT) out[k] = v
    }
    return out
  } catch {
    return { ...defaults }
  }
}

function TenderProposalUploadModal({
  tenderId,
  tenderCounterparties,
  estimateItems: allEstimateItems,
  docNames: candidateDocNames,
  versionsByDoc,
  onClose,
  onSaved,
}) {
  // Загрузка КП — только на текущую версию. История здесь не является
  // вариантами для выбора даже при явной передаче всех строк.
  const estimateItems = useMemo(() => (allEstimateItems || []).filter(isCurrentEstimateRow), [allEstimateItems])
  const docNames = useMemo(() => {
    const names = new Set(estimateItems.map(estimateDocName))
    return candidateDocNames.filter(n => names.has(n))
  }, [estimateItems, candidateDocNames])
  // Только участники, что не отказались.
  const activeParticipants = useMemo(
    () => (tenderCounterparties || []).filter(tc => tc.status !== 'declined'),
    [tenderCounterparties]
  )

  const [counterpartyId, setCounterpartyId] = useState(
    activeParticipants[0]?.counterparty_id || ''
  )
  const [docName, setDocName] = useState(docNames[0] || '')
  const [format, setFormat] = useState('A') // 'A' | 'B'
  const [kindHint, setKindHint] = useState('auto') // для формата B: auto | materials | works | column
  // task 347: дата предоставления КП — обязательное поле. Дефолт — сегодня.
  const [proposalDate, setProposalDate] = useState(() => {
    const d = new Date()
    const yyyy = d.getFullYear()
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
  })

  const fileRef = useRef(null)
  // Файл/результат одного чтения не смешиваются с более новой попыткой.
  const attemptRef = useRef(0)
  const parsedFileRef = useRef(null)
  const saveLockRef = useRef(false)
  const [reading, setReading] = useState(false)
  const [workbook, setWorkbook] = useState(null)
  const [sheetNames, setSheetNames] = useState([])
  const [sheetName, setSheetName] = useState('')
  const [sheetNameWork, setSheetNameWork] = useState('') // task 367: second sheet for works (format B)
  const [startRow, setStartRow] = useState('2')
  const [endRow, setEndRow] = useState('')

  const [mapA, setMapA] = useState(() => loadMap('tender-proposal-cols-a', A_DEFAULTS))
  const [mapB, setMapB] = useState(() => loadMap('tender-proposal-cols-b', B_DEFAULTS))

  const [preview, setPreview] = useState(null) // { records, warnings, unmatched }
  const [saving, setSaving] = useState(false)
  const previewBasis = useRef(null)
  const versionId = currentEstimateVersionId(estimateItems, docName)
  const version = versionsByDoc?.get(docName)
  // Меняется ВОР или его версия — старое распознавание больше не годится.
  useEffect(() => {
    setPreview(null)
    previewBasis.current = null
  }, [docName, versionId])

  // persist mapping
  useEffect(() => {
    try { localStorage.setItem('tender-proposal-cols-a', JSON.stringify(mapA)) } catch { /* localStorage недоступен — игнорируем */ }
  }, [mapA])
  useEffect(() => {
    try { localStorage.setItem('tender-proposal-cols-b', JSON.stringify(mapB)) } catch { /* localStorage недоступен — игнорируем */ }
  }, [mapB])

  const columnPreviews = useMemo(
    () => getColumnPreviews(workbook, sheetName, COLUMN_COUNT),
    [workbook, sheetName]
  )

  // Авто-определение столбцов формата A по заголовкам листа (в т.ч. скрытый якорь
  // ID из шаблона ОСП, а также «Цена материалов»/«Цена работ»). Найденные поля
  // заполняются, остальные (и ручные правки) сохраняются.
  const autodetectColumns = (wb, sheetNm) => {
    if (!wb || !sheetNm) return
    const sheet = wb.Sheets[sheetNm]
    if (!sheet) return
    try {
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 })
      const detected = detectColumnsFromHeader(rows)
      // anchor выставляем строго по факту: даже если заголовки не распознаны,
      // не тянем ID-колонку из прежнего файла (чужой якорь нельзя игнорировать).
      setMapA(prev => ({ ...prev, ...detected, anchor: detected.anchor ?? null }))
    } catch { /* игнорируем — останется дефолт/ручной маппинг */ }
  }

  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || saveLockRef.current) return
    const attempt = ++attemptRef.current
    parsedFileRef.current = null
    previewBasis.current = null
    setPreview(null)
    setWorkbook(null)
    setSheetNames([])
    setSheetName('')
    setSheetNameWork('')
    setReading(true)
    try {
      const buf = await file.arrayBuffer()
      if (attempt !== attemptRef.current) return
      const wb = XLSX.read(new Uint8Array(buf), { type: 'array' })
      const firstSheet = wb.SheetNames?.[0] || ''
      if (!firstSheet) throw new Error('В книге нет листов')
      parsedFileRef.current = { file, attempt, wb }
      setWorkbook(wb)
      setSheetNames(wb.SheetNames || [])
      setSheetName(firstSheet)
      setStartRow('2')
      setEndRow('')
      autodetectColumns(wb, firstSheet)
    } catch (err) {
      if (attempt === attemptRef.current) alert('Ошибка чтения файла: ' + err.message)
    } finally {
      if (attempt === attemptRef.current) setReading(false)
    }
  }

  // Наименование + иерархический № позиции ВОР по estimate_item_id — для превью цифр.
  const itemInfoById = useMemo(() => {
    const items = (estimateItems || []).filter(
      it => estimateDocName(it) === docName && !it.is_section
    )
    const displayMap = buildDisplayNumberMap(items)
    const m = new Map()
    for (const [disp, it] of displayMap) m.set(it.id, { name: it.cost_name, num: disp })
    return m
  }, [estimateItems, docName])

  const fmtMoney = (n) => (Number(n) || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const previewTotal = useMemo(
    () => (preview?.records || []).reduce((s, r) => s + (Number(r.total_cost) || 0), 0),
    [preview]
  )

  const handleRecognize = () => {
    const parsed = parsedFileRef.current
    if (saveLockRef.current) return
    if (!workbook || !sheetName || !parsed || parsed.wb !== workbook || parsed.attempt !== attemptRef.current) {
      alert('Сначала выберите файл и лист.')
      return
    }
    if (!docNames.includes(docName)) {
      alert('Выберите текущий ВОР.')
      return
    }
    previewBasis.current = { docName, versionId, file: parsed.file, attempt: parsed.attempt }
    const rowRange = { start: startRow, end: endRow }
    if (format === 'A') {
      const result = parseByPosition({
        workbook, sheetName, columnMap: mapA, rowRange,
        estimateItems, docName,
      })
      setPreview(result)
    } else {
      // task 367: two-sheet support for format B
      if (sheetNameWork) {
        // Two-sheet mode: parse each sheet with forced type
        const rMat = parseByAggregate({
          workbook, sheetName, columnMap: mapB, rowRange,
          estimateItems, docName, kindHint: 'materials',
        })
        const rWork = parseByAggregate({
          workbook, sheetName: sheetNameWork, columnMap: mapB, rowRange,
          estimateItems, docName, kindHint: 'works',
        })
        const invalidAnchors = (rMat.invalidAnchors || 0) + (rWork.invalidAnchors || 0)
        setPreview({
          invalidAnchors,
          records: invalidAnchors ? [] : mergeAggregateRecords(rMat.records, rWork.records),
          warnings: [...rMat.warnings, ...rWork.warnings],
          unmatched: [...rMat.unmatched, ...rWork.unmatched],
        })
      } else {
        // Single-sheet mode
        const result = parseByAggregate({
          workbook, sheetName, columnMap: mapB, rowRange,
          estimateItems, docName, kindHint,
        })
        setPreview(result)
      }
    }
  }

  const handleSave = async () => {
    if (saveLockRef.current) return
    if (preview?.invalidAnchors) {
      alert('В файле есть позиции другой версии ВОР. Скачайте новый шаблон; КП не изменено.')
      return
    }
    if (!preview || preview.records.length === 0) {
      alert('Нечего сохранять. Распознайте файл.')
      return
    }
    if (previewBasis.current?.docName !== docName || previewBasis.current?.versionId !== versionId ||
      previewBasis.current?.attempt !== attemptRef.current || !previewBasis.current?.file || !docNames.includes(docName)) {
      alert('Выбранный ВОР изменился. Распознайте КП заново.')
      return
    }
    if (!counterpartyId) {
      alert('Выберите контрагента.')
      return
    }
    if (!proposalDate) {
      alert('Укажите дату предоставления КП.')
      return
    }
    const sourceFile = previewBasis.current.file
    const records = preview.records
    saveLockRef.current = true
    setSaving(true)
    try {
      const { proposalGroupId, legacy } = await replaceTenderProposal({
        tenderId, counterpartyId, docName, estimateItems, records, proposalDate,
      })

      // Новая функция меняет статус в той же транзакции; старый путь
      // до миграции сохраняет прежний порядок.
      if (legacy) {
        const { error: statusErr } = await db.from('tender_counterparties')
          .update({ status: 'proposal_provided' }).eq('tender_id', tenderId).eq('counterparty_id', counterpartyId)
        if (statusErr) console.warn('Не удалось обновить статус участника:', statusErr.message)
      }

      try {
        await addProposalFile({
          tenderId, counterpartyId, file: sourceFile, fileKind: 'commercial_proposal',
          proposalGroupId, importSource: !!proposalGroupId,
        })
      } catch (fileErr) {
        console.warn('Не удалось сохранить исходный файл КП:', fileErr.message)
      }

      const cpName = activeParticipants.find(p => p.counterparty_id === counterpartyId)
        ?.counterparties?.name || 'контрагент'
      alert(`КП сохранён: ${records.length} позиций для «${cpName}» / «${docName}»`)
      onSaved?.()
    } catch (err) {
      console.error('Ошибка сохранения КП:', err)
      alert('Ошибка сохранения: ' + (err.message || err))
    } finally {
      saveLockRef.current = false
      setSaving(false)
    }
  }

  if (activeParticipants.length === 0) {
    return (
      // Клик по подложке НЕ закрывает окно — закрытие только крестиком/сохранением.
      <div className="modal-overlay">
        <div className="modal vor-import-modal" style={{ maxWidth: '480px' }}>
          <div className="modal-header">
            <h3>Загрузка КП</h3>
            <button className="modal-close" onClick={onClose} disabled={saving}>×</button>
          </div>
          <div style={{ padding: '1.5rem', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
            В тендере нет приглашённых участников. Сначала добавьте контрагентов
            во вкладке «Участники», затем загружайте КП.
          </div>
        </div>
      </div>
    )
  }
  if (docNames.length === 0) {
    return (
      <div className="modal-overlay">
        <div className="modal vor-import-modal" style={{ maxWidth: '480px' }}>
          <div className="modal-header">
            <h3>Загрузка КП</h3>
            <button className="modal-close" onClick={onClose} disabled={saving}>×</button>
          </div>
          <div style={{ padding: '1.5rem', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
            В тендере нет ни одного ВОРа. Сначала загрузите ВОР во вкладке «ВОР»,
            затем сравнивайте КП.
          </div>
        </div>
      </div>
    )
  }

  const currentFields = format === 'A' ? A_FIELDS : B_FIELDS
  const currentMap = format === 'A' ? mapA : mapB
  const setCurrentMap = format === 'A' ? setMapA : setMapB
  const updateCurrent = (key, value) => {
    setPreview(null)
    previewBasis.current = null
    setCurrentMap(prev => ({
      ...prev,
      [key]: value === '' ? null : Number(value),
    }))
  }

  return (
    <div className="modal-overlay">
      <div className="modal vor-import-modal">
        <div className="modal-header">
          <h3>Загрузить КП от участника</h3>
          <button className="modal-close" onClick={onClose} disabled={saving}>×</button>
        </div>
        <form
          onSubmit={(e) => { e.preventDefault(); handleRecognize() }}
          className="vor-import-form"
        >
          {/* Контрагент + ВОР + Дата КП */}
          <div className="vor-import-row">
            <div className="vor-import-field" style={{ flex: 2 }}>
              <label>Контрагент *</label>
              <select
                value={counterpartyId}
                onChange={(e) => setCounterpartyId(e.target.value)}
                required
              >
                {activeParticipants.map(tc => (
                  <option key={tc.counterparty_id} value={tc.counterparty_id}>
                    {tc.counterparties?.name || tc.counterparty_id}
                  </option>
                ))}
              </select>
            </div>
            <div className="vor-import-field" style={{ flex: 2 }}>
              <label>ВОР *</label>
              <select
                value={docName}
                onChange={(e) => { setDocName(e.target.value); setPreview(null) }}
                required
              >
                {docNames.map(n => <option key={n} value={n}>{n}{versionsByDoc?.has(n) ? ' — ' + estimateVersionLabel(versionsByDoc.get(n)) : ''}</option>)}
              </select>
              {version && <small>КП на {estimateVersionLabel(version, { accusative: true })} (текущая)</small>}
            </div>
            <div className="vor-import-field" style={{ flex: 1 }}>
              <label>Дата КП *</label>
              <input
                type="date"
                value={proposalDate}
                onChange={(e) => setProposalDate(e.target.value)}
                required
              />
            </div>
          </div>

          {/* Формат */}
          <div className="vor-import-section">
            <div className="vor-import-section-head">
              <span className="vor-import-section-title">Формат КП</span>
            </div>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
              <label className="proposal-format-card" style={{ flex: 1, minWidth: 220 }}>
                <input
                  type="radio"
                  name="proposal-format"
                  value="A"
                  checked={format === 'A'}
                  onChange={() => { setFormat('A'); setPreview(null) }}
                />
                <span>
                  <strong>По позициям ВОР</strong>
                  <small>Excel совпадает построчно с нашим ВОРом, матчинг по № п/п</small>
                </span>
              </label>
              <label className="proposal-format-card" style={{ flex: 1, minWidth: 220 }}>
                <input
                  type="radio"
                  name="proposal-format"
                  value="B"
                  checked={format === 'B'}
                  onChange={() => { setFormat('B'); setPreview(null) }}
                />
                <span>
                  <strong>По агрегатам (Материалы / Работы)</strong>
                  <small>Матчинг по наименованию и ед.изм; цена применяется ко всем совпадениям</small>
                </span>
              </label>
            </div>
            {/* task 367: hide kindHint in two-sheet mode, show in single-sheet mode */}
            {format === 'B' && !sheetNameWork && (
              <div style={{ marginTop: '0.75rem' }}>
                <label className="vor-import-field" style={{ display: 'block' }}>
                  <span style={{
                    fontSize: '0.6875rem', fontWeight: 600,
                    letterSpacing: '0.06em', textTransform: 'uppercase',
                    color: 'var(--text-tertiary)',
                    display: 'block', marginBottom: '0.3125rem',
                  }}>Тип строк</span>
                  <select value={kindHint} onChange={(e) => setKindHint(e.target.value)}>
                    <option value="auto">Авто (по имени листа: «Материалы» / «Работы»)</option>
                    <option value="materials">Все строки — материалы</option>
                    <option value="works">Все строки — работы</option>
                    <option value="column">Брать из колонки «Тип»</option>
                  </select>
                </label>
              </div>
            )}
          </div>

          {/* Файл */}
          <div className="vor-import-field">
            <label>Файл Excel *</label>
            <input
              ref={fileRef}
              disabled={saving}
              type="file"
              accept=".xlsx,.xls"
              onChange={handleFileSelect}
            />
            {workbook && (
              <small style={{ marginTop: '0.25rem', color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>
                Загружено листов: {sheetNames.length}
              </small>
            )}
          </div>

          {/* Лист + диапазон */}
          {workbook && (
            <>
              {/* task 367: two-sheet support for format B */}
              {format === 'B' && sheetNames.length > 1 && (
                <div className="vor-import-row">
                  <div className="vor-import-field" style={{ flex: 2 }}>
                    <label>Лист — Материалы *</label>
                    <select
                      value={sheetName}
                      onChange={(e) => { setSheetName(e.target.value); setPreview(null) }}
                    >
                      {sheetNames.map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </div>
                  <div className="vor-import-field" style={{ flex: 2 }}>
                    <label>Лист — Работы (опционально)</label>
                    <select
                      value={sheetNameWork}
                      onChange={(e) => { setSheetNameWork(e.target.value); setPreview(null) }}
                    >
                      <option value="">— тот же лист / авто</option>
                      {sheetNames.map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </div>
                </div>
              )}
              {/* Single-sheet mode or format A: show single sheet selector */}
              {!(format === 'B' && sheetNames.length > 1) && (
                <div className="vor-import-row">
                  {sheetNames.length > 1 && (
                    <div className="vor-import-field" style={{ flex: 2 }}>
                      <label>Лист Excel</label>
                      <select
                        value={sheetName}
                        onChange={(e) => { setSheetName(e.target.value); setPreview(null); if (format === 'A') autodetectColumns(workbook, e.target.value) }}
                      >
                        {sheetNames.map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                  )}
                </div>
              )}
              <div className="vor-import-row">
                <div className="vor-import-field">
                  <label>Со строки</label>
                  <input
                    type="number" min="1" value={startRow}
                    onChange={(e) => { setStartRow(e.target.value); setPreview(null) }}
                    placeholder="2"
                  />
                </div>
                <div className="vor-import-field">
                  <label>По строку</label>
                  <input
                    type="number" min="1" value={endRow}
                    onChange={(e) => { setEndRow(e.target.value); setPreview(null) }}
                    placeholder="Все"
                  />
                </div>
              </div>

              {/* Column mapping */}
              <div className="vor-import-section">
                <div className="vor-import-section-head">
                  <span className="vor-import-section-title">Сопоставление столбцов</span>
                  <button
                    type="button"
                    className="vor-import-reset"
                    onClick={() => format === 'A' ? setMapA({ ...A_DEFAULTS }) : setMapB({ ...B_DEFAULTS })}
                  >Сбросить</button>
                </div>
                {format === 'A' && (
                  <p style={{ margin: '0 0 0.625rem', fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>
                    Столбцы определяются автоматически по заголовкам. Указывайте столбцы с
                    <strong> ценой ЗА ЕДИНИЦУ</strong> (не суммы/итоги). Если файл выгружен из ОСП —
                    заполнен скрытый «Якорь ID», и сопоставление точное. Проверьте цифры в превью ниже.
                  </p>
                )}
                <div className="vor-column-map-grid">
                  {currentFields.map(f => {
                    const required = (format === 'A' && (f.key === 'priceMaterial' || f.key === 'priceWork'))
                      || (format === 'B' && (f.key === 'name' || f.key === 'price'))
                    const optionalIfNotColumn = format === 'B' && f.key === 'kind' && kindHint !== 'column'
                    return (
                      <label key={f.key} className="vor-column-map-row">
                        <span className="vor-column-map-label">
                          {f.label} {required && <span style={{ color: '#dc2626' }}>*</span>}
                          {optionalIfNotColumn && (
                            <span style={{ color: 'var(--text-tertiary)', fontSize: '0.6875rem' }}> (только если «брать из колонки»)</span>
                          )}
                        </span>
                        <select
                          className="vor-column-map-select"
                          value={currentMap[f.key] ?? ''}
                          onChange={(e) => updateCurrent(f.key, e.target.value)}
                        >
                          <option value="">— не использовать</option>
                          {Array.from({ length: COLUMN_COUNT }, (_, idx) => {
                            const letter = XLSX.utils.encode_col(idx)
                            const prev = columnPreviews[idx]
                            return (
                              <option key={idx} value={idx}>
                                {letter}{prev ? ` — ${prev}` : ''}
                              </option>
                            )
                          })}
                        </select>
                      </label>
                    )
                  })}
                </div>
              </div>
            </>
          )}

          {/* Preview */}
          {preview && (
            <div className="vor-import-section">
              <div className="vor-import-section-head">
                <span className="vor-import-section-title">
                  Распознано: {preview.records.length} позиций
                </span>
                <span style={{ fontSize: '0.8125rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  ИТОГО КП: {fmtMoney(previewTotal)} ₽
                </span>
              </div>

              {/* Структура файла не совпадает с ВОР: много «уже была» / «не похоже» —
                  формат «По позициям» не подходит, рекомендуем шаблон с якорем. */}
              {format === 'A' && preview.warnings.length > 8 && (
                <div style={{
                  background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.35)',
                  borderRadius: 8, padding: '0.625rem 0.75rem', marginBottom: '0.625rem',
                  fontSize: '0.75rem', color: '#b91c1c', lineHeight: 1.45,
                }}>
                  <strong>Много несовпадений ({preview.warnings.length}).</strong> Похоже, структура
                  файла отличается от ВОР (детальная смета с повторами/лишними материалами) —
                  формат «По позициям ВОР» тут не подойдёт, цены привяжутся не к своим позициям.
                  {' '}Надёжнее: <strong>скачайте ВОР из ОСП</strong> (кнопка «Экспорт» на вкладке
                  ВОР), впишите цены в столбцы «Цена материалов/работ» и загрузите обратно —
                  сопоставление пойдёт по скрытому ID, без ошибок.
                </div>
              )}

              {/* Живой превью цифр — чтобы сразу увидеть, если цена «съехала» (миллиарды) */}
              {preview.records.length > 0 && (
                <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--border-color)', borderRadius: 8, marginBottom: '0.625rem' }}>
                  <table className="data-table" style={{ margin: 0, fontSize: '0.75rem' }}>
                    <thead>
                      <tr>
                        <th style={{ width: 48 }}>№</th>
                        <th>Наименование (ВОР)</th>
                        <th style={{ width: 90, textAlign: 'right' }}>Цена мат.</th>
                        <th style={{ width: 90, textAlign: 'right' }}>Цена раб.</th>
                        <th style={{ width: 120, textAlign: 'right' }}>ИТОГО</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.records.slice(0, 40).map((r, i) => {
                        const info = itemInfoById.get(r.estimate_item_id)
                        return (
                          <tr key={r.estimate_item_id || i}>
                            <td style={{ color: 'var(--text-tertiary)' }}>{info?.num || '—'}</td>
                            <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={info?.name || ''}>
                              {info?.name || <span style={{ color: 'var(--text-tertiary)' }}>— не сопоставлено —</span>}
                            </td>
                            <td style={{ textAlign: 'right' }}>{r.unit_price_materials ? fmtMoney(r.unit_price_materials) : '—'}</td>
                            <td style={{ textAlign: 'right' }}>{r.unit_price_works ? fmtMoney(r.unit_price_works) : '—'}</td>
                            <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmtMoney(r.total_cost)}</td>
                          </tr>
                        )
                      })}
                      {preview.records.length > 40 && (
                        <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-tertiary)' }}>… и ещё {preview.records.length - 40} позиций</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
              <p style={{ margin: '0 0 0.625rem', fontSize: '0.6875rem', color: 'var(--text-tertiary)' }}>
                Проверьте цены и ИТОГО. Если суммы неправдоподобно большие — вероятно выбран не тот
                столбец цены (взята сумма вместо цены за единицу): поправьте «Сопоставление столбцов».
              </p>

              {preview.warnings.length > 0 && (
                <ul style={{ margin: '0 0 0.625rem', paddingLeft: '1.25rem', fontSize: '0.75rem', color: '#b45309' }}>
                  {preview.warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              )}
              {preview.unmatched.length > 0 && (
                <details style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>
                  <summary style={{ cursor: 'pointer' }}>
                    Не сматчено: {preview.unmatched.length} строк
                  </summary>
                  <ul style={{ marginTop: '0.375rem', paddingLeft: '1.25rem', maxHeight: 160, overflow: 'auto' }}>
                    {preview.unmatched.slice(0, 50).map((u, i) => (
                      <li key={i}>
                        Стр. {u.row}: {u.name || u.rowNumber} — {u.reason}
                      </li>
                    ))}
                    {preview.unmatched.length > 50 && (
                      <li><em>… и ещё {preview.unmatched.length - 50}</em></li>
                    )}
                  </ul>
                </details>
              )}
            </div>
          )}

          <div className="vor-import-actions">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
              Отмена
            </button>
            <button type="submit" className="btn-secondary" disabled={!workbook || reading || saving}>
              {preview ? 'Перераспознать' : 'Распознать'}
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={handleSave}
              disabled={!preview || preview.invalidAnchors > 0 || preview.records.length === 0 || reading || saving}
            >
              {saving ? 'Сохранение…' : 'Сохранить КП'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default TenderProposalUploadModal
