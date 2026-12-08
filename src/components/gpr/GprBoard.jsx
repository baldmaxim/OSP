// Вкладка «ГПР»: показ загруженной редакции — шапка (редакция, основание, контрольные сроки), «Основания», поиск и фильтры, шкала с деревом
// работ, «Договоры подряда», окна работы и истории, предпросмотр листов и документов, выгрузка в Excel. Данные приходят из GprWorkspace
// (там же состояния «нет таблиц», «график не добавлен», ошибки). Состояние показа (поиск, фильтр, раскрытые ветки) живёт здесь: у
// каждой редакции своё (key — id редакции), а перезагрузка данных его не сбрасывает.
// Кнопки правки (этап 3в) выводятся только при editing (GprWorkspace: право «Объекты» + обработчики) и только у действующей редакции:
// шапка — «Добавить договор подряда», «Изменить сроки по ДС», «Загрузить новую редакцию», «Сменить документ листов», «Удалить график»
// (последняя — по условиям gpr_delete); карточки договоров — «Изменить» и «Удалить»; окно работы — «Добавить этап подрядчика».
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { saveAs } from 'file-saver'
import S3DocumentPreview from '../S3DocumentPreview'
import { useRole } from '../../contexts/RoleContext'
import { gprErrorText, loadFilesByIds, loadRowsFull, resolveDocumentFile } from '../../services/gpr'
import GprBasis from './GprBasis'
import GprContracts from './GprContracts'
import GprHistoryDialog from './GprHistoryDialog'
import GprRowDialog from './GprRowDialog'
import GprTimeline from './GprTimeline'
import { GPR_FILTERS, analyzeRows, applyFilter, buildScale, collapseAllKeys, expandAllKeys, expandedToDepth, flattenTree } from './gprModel'
import { DELETED_DOC_TEXT, XLSX_MIME, canDeleteGraph, canOpenContractFiles, exportFileName, formatDateTimeRu, stageIndex } from './gprView'

// Больше строк — по умолчанию раскрыты только корни (обзор разделов), иначе — корни и первый уровень.
export const GPR_EXPAND_LIMIT = 600

export default function GprBoard({
  objectId, objectName, canEdit, editing = null, revisions, revisionsById, active, shown, data, refreshError = '', refreshing = false, onReload, onView,
}) {
  const { canView, canEdit: canEditSection, isAdmin, isSuperAdmin } = useRole()
  const archived = shown.status !== 'active'
  const analysis = useMemo(() => analyzeRows(data.rows, data.contracts), [data.rows, data.contracts])
  const scale = useMemo(() => buildScale(data.rows, data.contracts), [data.rows, data.contracts])
  const stageInfo = useMemo(() => stageIndex(analysis), [analysis])
  const hueIndex = useMemo(() => new Map(data.contracts.map((c, i) => [c.id, i])), [data.contracts])

  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query) // набор букв не ждёт пересчёта: фильтр по 5000 строк отстаёт от поля на кадр-другой
  const [filter, setFilter] = useState('all')
  const [manual, setManual] = useState(null) // раскрытие, заданное руками для текущих поиска и фильтра: { key, set }
  const [rowKey, setRowKey] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [preview, setPreview] = useState(null)
  const [notice, setNotice] = useState(null)
  const [exporting, setExporting] = useState(false)

  const filtered = useMemo(() => applyFilter(analysis, { query: deferredQuery, filter }), [analysis, deferredQuery, filter])
  // Раскрытие: вручную заданное для этих поиска и фильтра; иначе — ветки с найденным (их даёт тот же applyFilter, второй раз не считается);
  // без поиска — по умолчанию. Новый поиск или фильтр руками заданное раскрытие сбрасывают.
  const filterKey = `${deferredQuery}\u0000${filter}`
  const defaultExpanded = useMemo(() => expandedToDepth(analysis.tree, analysis.counts.rows > GPR_EXPAND_LIMIT ? 0 : 1), [analysis])
  const expanded = manual && manual.key === filterKey ? manual.set : (filtered.active ? filtered.expand : defaultExpanded)
  const flat = useMemo(() => flattenTree(analysis.tree, { expanded, visible: filtered.visible }), [analysis, expanded, filtered])
  const expandedRef = useRef(expanded)
  const filterKeyRef = useRef(filterKey)
  useEffect(() => {
    expandedRef.current = expanded
    filterKeyRef.current = filterKey
  })

  const toggleKey = useCallback((key) => {
    const next = new Set(expandedRef.current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setManual({ key: filterKeyRef.current, set: next })
  }, [])
  const openRow = useCallback((key) => setRowKey(key), [])

  // Документ карточки — файл читается при открытии; исключение несёт текст для человека (показывает вызвавший блок). isAlive — вызвавшее
  // окно ещё открыто: закрыли его, пока шёл запрос, — предпросмотр не открывается.
  const openDocument = useCallback(async (documentId, isAlive = null) => {
    const { document, file } = await resolveDocumentFile(objectId, documentId)
    if (isAlive && !isAlive()) return
    if (!document) throw new Error(DELETED_DOC_TEXT)
    if (!file) throw new Error('У документа нет подписанного файла')
    setPreview({ doc: file, page: null })
  }, [objectId])
  const openFile = useCallback(async (fileId, isAlive = null) => {
    const [file] = await loadFilesByIds([fileId])
    if (isAlive && !isAlive()) return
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

  // Выгружается действующая редакция (её паспорт принимает загрузка новой редакции, у прежней — stale_export), даже если на вкладке прежняя.
  const doExport = async () => {
    setExporting(true)
    setNotice(null)
    try {
      const [rows, { exportGprExcel }] = await Promise.all([loadRowsFull(active.id), import('./gprImport')])
      const bytes = exportGprExcel({
        rows,
        passport: { object_id: objectId, object_name: objectName, contract_no: active.contract_no, revision_id: active.id, revision_no: active.revision_no, fingerprint: active.fingerprint },
      })
      saveAs(new Blob([bytes], { type: XLSX_MIME }), exportFileName(objectName, active.revision_no))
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
  const edit = archived ? null : editing
  const mayDeleteGraph = canDeleteGraph({ revisionsCount: revisions.length, contractsCount: data.contracts.length, isAdmin: isAdmin || isSuperAdmin })
  const contractFiles = canOpenContractFiles({ canView, canEdit: canEditSection })
  const editButtons = edit ? [
    edit.onAddContract && ['Добавить договор подряда', edit.onAddContract],
    edit.onReviseDates && ['Изменить сроки по ДС', edit.onReviseDates],
    edit.onNewRevision && ['Загрузить новую редакцию', edit.onNewRevision],
    edit.onChangeSheetSource && ['Сменить документ листов', edit.onChangeSheetSource],
    edit.onDeleteGraph && mayDeleteGraph && ['Удалить график', edit.onDeleteGraph, true],
  ].filter(Boolean) : []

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
          <button type="button" className="gpr-btn" disabled={refreshing} aria-busy={refreshing} onClick={onReload}>{refreshing ? 'Обновляем…' : 'Обновить'}</button>
          <button type="button" className="gpr-btn" onClick={() => setHistoryOpen(true)}>История редакций{revisions.length > 1 ? ` (${revisions.length})` : ''}</button>
          <button type="button" className="gpr-btn" disabled={exporting} onClick={doExport} title={archived ? `Выгружается действующая редакция № ${active.revision_no}` : undefined}>
            {exporting ? 'Excel…' : archived ? 'Выгрузить действующую в Excel' : 'Выгрузить в Excel'}
          </button>
        </div>
      </header>
      {editButtons.length > 0 && (
        <div className="gpr-edit-bar" role="group" aria-label="Правка графика">
          {editButtons.map(([label, handler, danger]) => (
            <button key={label} type="button" className={`gpr-btn${danger ? ' gpr-btn--danger' : ''}`} onClick={() => handler()}>{label}</button>
          ))}
        </div>
      )}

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

      <div className="gpr-toolbar" data-applied-query={deferredQuery} data-applied-filter={filter}>
        <input
          type="search"
          className="gpr-field gpr-search"
          placeholder="Код, работа, договор, подрядчик"
          aria-label="Поиск по коду, работе, договору и подрядчику"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="gpr-filters" role="group" aria-label="Фильтр работ">
          {GPR_FILTERS.map((f) => (
            <button key={f.id} type="button" className={`gpr-seg${filter === f.id ? ' is-on' : ''}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label} <span className="gpr-count">{filterCounts[f.id]}</span>
            </button>
          ))}
        </div>
        <div className="gpr-expand">
          <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => setManual({ key: filterKey, set: expandAllKeys(analysis.tree) })}>Раскрыть все</button>
          <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => setManual({ key: filterKey, set: collapseAllKeys() })}>Свернуть все</button>
        </div>
        {filtered.active && <span className="gpr-found" role="status">Найдено работ: <b>{filtered.matches.size}</b>{filtered.orphanStages.length ? `, этапов без строки: ${filtered.orphanStages.length}` : ''}</span>}
      </div>

      {nothingFound
        ? <p className="gpr-muted gpr-nothing" role="status">Ничего не найдено: измените запрос или фильтр.</p>
        : <GprTimeline flat={flat} byKey={analysis.byKey} scale={scale} orphans={filtered.orphanStages} hueIndex={hueIndex} resetKey={filterKey} onToggle={toggleKey} onOpenRow={openRow} />}

      {!archived && (
        <GprContracts
          contracts={data.contracts}
          stageInfo={stageInfo}
          contractFiles={contractFiles}
          onOpenRow={openRow}
          onOpenDocument={openDocument}
          onOpenFile={openFile}
          onEdit={edit?.onEditContract || null}
          onDelete={edit?.onDeleteContract || null}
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
          onAddStage={edit?.onAddStage || null}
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
