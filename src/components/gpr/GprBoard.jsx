// Вкладка «ГПР»: показ загруженной редакции — шапка (редакция, основание, контрольные сроки), «Основания», поиск и фильтры, шкала с деревом
// работ, «Договоры подряда», окна работы и истории, предпросмотр листов и документов, выгрузка в Excel. Данные приходят из GprWorkspace
// (там же состояния «нет таблиц», «график не добавлен», ошибки). Состояние показа (поиск, фильтр, раскрытые ветки) живёт здесь: у
// каждой редакции своё (key — id редакции), а перезагрузка данных его не сбрасывает.
// Этап 3в подключает окна правки через необязательные обработчики: onEditContract, onDeleteContract, onAddStage (договоры и работы).
import { useCallback, useMemo, useState } from 'react'
import { saveAs } from 'file-saver'
import S3DocumentPreview from '../S3DocumentPreview'
import { gprErrorText, loadFilesByIds, loadRowsFull, resolveDocumentFile } from '../../services/gpr'
import GprBasis from './GprBasis'
import GprContracts from './GprContracts'
import GprHistoryDialog from './GprHistoryDialog'
import GprRowDialog from './GprRowDialog'
import GprTimeline from './GprTimeline'
import { GPR_FILTERS, analyzeRows, applyFilter, buildScale, collapseAllKeys, expandAllKeys, expandedToDepth, flattenTree } from './gprModel'
import { DELETED_DOC_TEXT, XLSX_MIME, exportFileName, formatDateTimeRu, stageIndex } from './gprView'

export default function GprBoard({
  objectId, objectName, canEdit, revisions, revisionsById, shown, data, refreshError = '', onReload, onView,
  onEditContract = null, onDeleteContract = null, onAddStage = null,
}) {
  const archived = shown.status !== 'active'
  const analysis = useMemo(() => analyzeRows(data.rows, data.contracts), [data.rows, data.contracts])
  const scale = useMemo(() => buildScale(data.rows, data.contracts), [data.rows, data.contracts])
  const stageInfo = useMemo(() => stageIndex(analysis), [analysis])
  const hueIndex = useMemo(() => new Map(data.contracts.map((c, i) => [c.id, i])), [data.contracts])

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [expanded, setExpanded] = useState(() => expandedToDepth(analysis.tree, 1))
  const [rowKey, setRowKey] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [preview, setPreview] = useState(null)
  const [notice, setNotice] = useState(null)
  const [exporting, setExporting] = useState(false)

  const filtered = useMemo(() => applyFilter(analysis, { query, filter }), [analysis, query, filter])
  const flat = useMemo(() => flattenTree(analysis.tree, { expanded, visible: filtered.visible }), [analysis, expanded, filtered])

  // Поиск или фильтр меняются — раскрыты ветки с найденным; сброс — прежнее раскрытие по умолчанию.
  const setSearch = (nextQuery, nextFilter) => {
    setQuery(nextQuery)
    setFilter(nextFilter)
    const next = applyFilter(analysis, { query: nextQuery, filter: nextFilter })
    setExpanded(next.active ? new Set(next.expand) : expandedToDepth(analysis.tree, 1))
  }
  const toggleKey = useCallback((key) => setExpanded((s) => {
    const next = new Set(s)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  }), [])
  const openRow = useCallback((key) => setRowKey(key), [])

  // Документ карточки — файл читается при открытии; исключение несёт текст для человека (показывает вызвавший блок).
  const openDocument = useCallback(async (documentId) => {
    const { document, file } = await resolveDocumentFile(objectId, documentId)
    if (!document) throw new Error(DELETED_DOC_TEXT)
    if (!file) throw new Error('У документа нет подписанного файла')
    setPreview({ doc: file, page: null })
  }, [objectId])
  const openFile = useCallback(async (fileId) => {
    const [file] = await loadFilesByIds([fileId])
    if (!file) throw new Error('Файл недоступен: он удалён или нет права его читать')
    setPreview({ doc: file, page: null })
  }, [])
  const previewAt = useCallback((file, page) => setPreview({ doc: file, page: page ?? null }), [])

  // Основания: показанная редакция и редакции, на чьи листы ссылаются перенесённые в неё строки.
  const sources = useMemo(() => {
    const ids = [shown.id]
    const seen = new Set(ids)
    for (const r of data.rows) {
      if (r.sheet_revision_id && !seen.has(r.sheet_revision_id)) { seen.add(r.sheet_revision_id); ids.push(r.sheet_revision_id) }
    }
    return ids.map((id) => revisionsById.get(id)).filter(Boolean).map((revision) => ({ revision, sheets: data.sheets.get(revision.id) || [] }))
  }, [shown.id, data.rows, data.sheets, revisionsById])

  const doExport = async () => {
    setExporting(true)
    setNotice(null)
    try {
      const [rows, { exportGprExcel }] = await Promise.all([loadRowsFull(shown.id), import('./gprImport')])
      const bytes = exportGprExcel({
        rows,
        passport: { object_id: objectId, object_name: objectName, contract_no: shown.contract_no, revision_id: shown.id, revision_no: shown.revision_no, fingerprint: shown.fingerprint },
      })
      saveAs(new Blob([bytes], { type: XLSX_MIME }), exportFileName(objectName, shown.revision_no))
    } catch (e) {
      setNotice({ kind: 'error', text: `Выгрузка не получилась: ${gprErrorText(e)}` })
    } finally {
      setExporting(false)
    }
  }

  const { counts } = analysis
  const filterCounts = { all: counts.rows, contracts: counts.withContracts, deviations: counts.deviatingRows, clarify: counts.clarify + counts.orphanStages }
  const openedInfo = rowKey ? analysis.byKey.get(rowKey) : null
  const nothingFound = flat.length === 0 && filtered.orphanStages.length === 0

  return (
    <section className="gpr-root" aria-label="График производства работ" data-gpr-state="ready" data-can-edit={canEdit ? '1' : '0'} data-revision={shown.revision_no}>
      <header className="gpr-head">
        <div className="gpr-head-title">
          <h3 className="gpr-h">{shown.title || 'График строительных работ'}</h3>
          <p className="gpr-muted gpr-head-meta">
            <span>Редакция № {shown.revision_no}{archived ? ' (прежняя)' : ''}</span>
            <span> · Основание: {shown.basis_label || 'не указано'}</span>
            {shown.created_by_name || shown.created_at ? <span> · {[shown.created_by_name, formatDateTimeRu(shown.created_at)].filter(Boolean).join(', ')}</span> : null}
          </p>
        </div>
        <div className="gpr-head-actions">
          <button type="button" className="gpr-btn" onClick={onReload}>Обновить</button>
          <button type="button" className="gpr-btn" onClick={() => setHistoryOpen(true)}>История редакций{revisions.length > 1 ? ` (${revisions.length})` : ''}</button>
          <button type="button" className="gpr-btn" disabled={exporting} onClick={doExport}>{exporting ? 'Excel…' : 'Выгрузить в Excel'}</button>
        </div>
      </header>

      {archived && (
        <div className="gpr-banner" role="status" data-gpr-banner="archived">
          Прежняя редакция № {shown.revision_no} — только просмотр. Этапы подрядчиков относятся к действующей редакции и здесь не показаны.{' '}
          <button type="button" className="gpr-link" onClick={() => onView(null)}>Открыть действующую</button>
        </div>
      )}
      {refreshError && <div className="gpr-banner gpr-banner--error" role="alert">Не удалось обновить график: {refreshError}</div>}
      {notice && (
        <div className={`gpr-banner${notice.kind === 'error' ? ' gpr-banner--error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.text}{' '}
          <button type="button" className="gpr-link" onClick={() => setNotice(null)}>Скрыть</button>
        </div>
      )}

      <div className="gpr-info">
        <GprBasis sources={sources} sourceLines={data.sourceLines} milestones={shown.milestones} shownRevisionId={shown.id} onOpenDocument={openDocument} onOpenFile={openFile} />
      </div>

      <p className="gpr-summary">
        <span>Работ: <b>{counts.rows}</b></span>
        <span>С договорами: <b>{counts.withContracts}</b></span>
        <span>С выходом за сроки: <b>{counts.deviatingRows}</b></span>
        <span>{filterCounts.clarify ? <>Требует уточнения: <b>{filterCounts.clarify}</b></> : 'Требует уточнения: нет'}</span>
      </p>

      <div className="gpr-toolbar">
        <input
          type="search"
          className="gpr-field gpr-search"
          placeholder="Код, работа, договор, подрядчик"
          aria-label="Поиск по коду, работе, договору и подрядчику"
          value={query}
          onChange={(e) => setSearch(e.target.value, filter)}
        />
        <div className="gpr-filters" role="group" aria-label="Фильтр работ">
          {GPR_FILTERS.map((f) => (
            <button key={f.id} type="button" className={`gpr-seg${filter === f.id ? ' is-on' : ''}`} aria-pressed={filter === f.id} onClick={() => setSearch(query, f.id)}>
              {f.label} <span className="gpr-count">{filterCounts[f.id]}</span>
            </button>
          ))}
        </div>
        <div className="gpr-expand">
          <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => setExpanded(expandAllKeys(analysis.tree))}>Раскрыть все</button>
          <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => setExpanded(collapseAllKeys())}>Свернуть все</button>
        </div>
        {filtered.active && <span className="gpr-found" role="status">Найдено работ: <b>{filtered.matches.size}</b>{filtered.orphanStages.length ? `, этапов без строки: ${filtered.orphanStages.length}` : ''}</span>}
      </div>

      {nothingFound
        ? <p className="gpr-muted gpr-nothing" role="status">Ничего не найдено: измените запрос или фильтр.</p>
        : <GprTimeline flat={flat} byKey={analysis.byKey} scale={scale} orphans={filtered.orphanStages} hueIndex={hueIndex} onToggle={toggleKey} onOpenRow={openRow} />}

      {!archived && (
        <GprContracts
          contracts={data.contracts}
          stageInfo={stageInfo}
          onOpenRow={openRow}
          onOpenDocument={openDocument}
          onOpenFile={openFile}
          onEdit={canEdit ? onEditContract : null}
          onDelete={canEdit ? onDeleteContract : null}
        />
      )}

      {openedInfo && (
        <GprRowDialog
          key={openedInfo.key}
          objectId={objectId}
          info={openedInfo}
          revisionsById={revisionsById}
          sheetsByRevision={data.sheets}
          onClose={() => setRowKey(null)}
          onOpenDocument={openDocument}
          onPreview={previewAt}
          onAddStage={canEdit && !archived ? onAddStage : null}
        />
      )}
      {historyOpen && (
        <GprHistoryDialog
          revisions={revisions}
          shownId={shown.id}
          onClose={() => setHistoryOpen(false)}
          onView={(id) => { setHistoryOpen(false); onView(id) }}
        />
      )}
      {preview && <S3DocumentPreview doc={preview.doc} page={preview.page} onClose={() => setPreview(null)} />}
    </section>
  )
}
