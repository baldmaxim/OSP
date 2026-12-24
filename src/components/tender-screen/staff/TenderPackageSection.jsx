import { useId, useState, useEffect } from 'react'
import { IconChevronDown, IconFile } from '../../icons/ActionIcons'
import TenderVorRdPanel from '../../TenderVorRdPanel'
import TenderRdCodesTab from '../../TenderRdCodesTab'
import TenderDocumentsTab from '../../TenderDocumentsTab'
import { DocTabsTree, EstimateTable } from './TenderEstimateTable'
import VorSearch from '../../vor-table/VorSearch'
import { searchWords } from '../../vor-table/vorRows'
import { DOC_SECTIONS } from '../../../utils/tenderScreenModel'
import LiveVorCard from './LiveVorCard'
import LiveVorBatch from './LiveVorBatch'
import { fetchDocuments } from '../../../services/s3'
import { VOR_STATEMENT_CATEGORY, LEGACY_VOR_CATEGORY } from '../../../services/tenderVorRd'
import { currentExcelBook } from '../../../utils/vorImportBooks'

// Вкладка «Тендерный пакет» (2.1) экрана тендера сотрудника: подвкладки «ВОР», «РД», «ТЗ», «График», «БСМ». Разметка перенесена из
// TenderDetailPage; данные, обработчики и права — у страницы (props):
//   sub — выбранная подвкладка; tenderId; canEdit — правка «Тендеров»;
//   vor — состояние ВОР: items (все позиции), docNames, selectedDoc / onSelectDoc, shown (позиции таблицы), preview (распознанные,
//     но не сохранённые позиции или null), collapsed / onToggleSection / canCollapse / onCollapseAll / onExpandAll (разделы таблицы),
//     onExport(doc) — xlsx выбранного ВОР ('all' — «Объединённый»), onClear, fileRef / onFileSelect (импорт Excel), onCancelPreview,
//     onSave / saving, filesCount / onFilesChange (файлы ВОР), filesToken — счётчик «файлы изменили снаружи» (окно «Документы (N)»);
//     onFilesUploaded(docs, files) — после загрузки в «Файлы ВОР» (страница открывает импорт позиций из книги Excel), onLoadFromFile(doc) —
//     «Загрузить позиции из «<книга>»» в пустом состоянии (файл есть, позиций нет), importHint / onDismissHint — подсказка вместо окна
//     импорта (состав ведёт EstiMat);
//   rd — { onChange, refreshToken } после правки файлов РД / то же для панели «РД»;
//   docs — { version, onChange, sectionsSupported } для таблиц ТЗ / График / БСМ.
// Файлы ВОР («Файлы ВОР ▾») и РД — на общей панели TenderVorRdPanel (part), «Шифр РД» — под файлами РД.

// Подвкладки документов тендера: ключ подвкладки → раздел в базе, подпись кнопки добавления.
const DOC_ADD_LABEL = { tz: 'Добавить ТЗ', graph: 'Добавить график', bsm: 'Добавить БСМ' }

// Ожидаемые столбцы Excel — подсказка в пустом состоянии.
const VOR_COLUMNS_HINT = 'Ожидаемые столбцы: A — № п/п, B — КОД, C — Наименование затрат, D — Ед. изм., E — Объём по виду работ, F — Общий расход.'

// Пустая таблица ВОР. Файл ВОР (вложение) и позиции — разные вещи: файлы есть, позиций нет — так и говорим, а при праве правки
// предлагаем загрузить позиции из актуальной книги Excel (то же окно импорта, что у «Импорт из Excel»).
function VorEmptyState({ tenderId, canEdit, vor }) {
  const filesCount = vor.filesCount
  const hasFiles = filesCount > 0
  // Актуальная книга Excel среди файлов ВОР: { status: 'loading' | 'ready' | 'error', book }. «Нет книги» — только при status ready.
  const [found, setFound] = useState({ status: 'loading', book: null })
  const [busy, setBusy] = useState(false)
  const canLoad = !!(canEdit && hasFiles && vor.onLoadFromFile)

  // Книгу читаем только для кнопки (при праве правки); файлы ВОР изменили — читаем заново. Файлы ВОР — «ведомость объёмов» и прежняя
  // общая категория «Загружены ранее» (в счётчике файлов ВОР они вместе).
  useEffect(() => {
    if (!canLoad) return undefined
    let alive = true
    setFound({ status: 'loading', book: null })
    Promise.all([
      fetchDocuments('tender', tenderId, VOR_STATEMENT_CATEGORY),
      fetchDocuments('tender', tenderId, LEGACY_VOR_CATEGORY),
    ])
      .then(([statements, legacy]) => { if (alive) setFound({ status: 'ready', book: currentExcelBook([...statements, ...legacy]) }) })
      .catch(() => { if (alive) setFound({ status: 'error', book: null }) })
    return () => { alive = false }
  }, [canLoad, tenderId, filesCount, vor.filesToken])
  const book = canLoad && found.status === 'ready' ? found.book : null
  const noBook = canLoad && found.status === 'ready' && !found.book

  const load = async () => {
    if (!book || busy) return
    setBusy(true)
    try {
      await vor.onLoadFromFile(book)
    } finally {
      setBusy(false)
    }
  }

  if (!hasFiles) {
    return (
      <div className="empty-state">
        <p>{filesCount === 0 ? 'ВОР ещё не загружен' : 'Позиции ВОР не загружены'}</p>
        <p className="hint">Нажмите «Импорт из Excel» и загрузите исходный ВОР. {VOR_COLUMNS_HINT}</p>
      </div>
    )
  }
  return (
    <div className="empty-state">
      <p>Файл ВОР загружен, позиции из него не загружены</p>
      {canEdit ? (
        <>
          {book && (
            <p>
              <button type="button" className="btn-primary" onClick={load} disabled={busy || vor.saving}>
                {busy ? 'Чтение файла…' : `Загрузить позиции из «${book.file_name}»`}
              </button>
            </p>
          )}
          <p className="hint">
            {book ? 'Откроется выбор листа и строк; позиции появятся в таблице после сохранения. Или нажмите «Импорт из Excel» и загрузите другую книгу. '
              : noBook ? 'Среди файлов ВОР нет книги Excel — загрузите её в «Файлы ВОР» или через «Импорт из Excel». '
                : 'Нажмите «Импорт из Excel» и загрузите ВОР в формате Excel. '}
            {VOR_COLUMNS_HINT}
          </p>
        </>
      ) : (
        <p className="hint">Позиции появятся в таблице после импорта книги Excel сотрудником с правом правки.</p>
      )}
    </div>
  )
}

function VorView({ tenderId, canEdit, vor, live }) {
  const filesId = useId()
  const [filesOpen, setFilesOpen] = useState(false)
  // Панель файлов монтируем при первом раскрытии (до него лишних выборок нет) и дальше держим скрытой.
  const [filesMounted, setFilesMounted] = useState(false)
  const hasData = !!vor.preview || vor.items.length > 0
  const [query, setQuery] = useState('')
  const searching = searchWords(query).length > 0
  const selectedAll = vor.selectedDoc === 'all'
  const slots = live?.summary?.slots || []
  const slot = slots.find(s => s.slotId === live?.selectedSlotId)
  const [batchBusy, setBatchBusy] = useState(false)
  const [cardBusy, setCardBusy] = useState(false)
  const [actionMessage,setActionMessage]=useState(null)
  const [blockedReleaseLinks,setBlockedReleaseLinks]=useState(new Set())
  const onPointerResult=(id,matches)=>setBlockedReleaseLinks(prev=>{const next=new Set(prev);if(matches)next.delete(id);else next.add(id);return next})
  useEffect(()=>{setActionMessage(null);setBlockedReleaseLinks(new Set())},[tenderId,live?.accessKey])

  const toggleFiles = () => {
    setFilesMounted(true)
    setFilesOpen((v) => !v)
  }

  return (
    <div className="estimate-section">
      {vor.preview && (
        <div className="estimate-verify-bar">
          <span>
            Распознано <strong>{vor.preview.length}</strong> позиций. Проверьте корректность и сохраните.
          </span>
          <div className="estimate-verify-actions">
            <button type="button" className="btn-secondary" onClick={vor.onCancelPreview} disabled={vor.saving}>
              Отмена
            </button>
            <button type="button" className="btn-primary" onClick={vor.onSave} disabled={vor.saving||!vor.confirmed}>
              {vor.saving ? 'Сохранение…' : 'Сохранить ВОР в тендер'}
            </button>
          </div>
        </div>
      )}

      {/* task 348: документы ВОР — переключение между ними и «Объединённый» (агрегированный из всех документов); у каждого —
          значок xlsx. Скрыто во время предпросмотра: там показывается ещё не сохранённый документ. */}
      {!vor.preview && (vor.hasVersions || slots.length > 0) && (
        <DocTabsTree
          docNames={vor.docNames}
          estimateItems={vor.items}
          selected={vor.selectedDoc}
          onSelect={vor.onSelectDoc}
          onExport={vor.onExport}
          liveSlots={slots}
          loadedVersions={live?.loadedVersions}
          intervalSec={live?.summary?.intervalSec} now={live?.now}
          selectedSlotId={live?.selectedSlotId}
          onSelectSlot={live?.onSelectSlot}
        />
      )}

      {!vor.preview && <LiveVorBatch key={live?.accessKey||'no-access'} summary={live?.summary} summaryError={live?.error} allowed={live?.canEdit&&!live.loading&&!live.error}
        reload={live?.reload} blocked={cardBusy} onBusyChange={setBatchBusy} onPointerResult={onPointerResult} accessKey={live?.accessKey}/>}
      {live?.error && (!live.error.unavailable || live.selectedSlotId || slots.length>0) && <div className="lv-alert" role="alert">{live.error.message} <button className="btn-secondary btn-sm" onClick={()=>live.reload()}>Повторить</button></div>}
      {!slot&&actionMessage&&<div className={actionMessage.ok?'lv-note':'lv-alert'} role={actionMessage.ok?'status':'alert'}>{actionMessage.text}</div>}
      {live?.selectedSlotId && !slot && !live?.error && <div className="lv-note">{live.loading?'Загрузка связи…':'Связь не найдена в этом тендере'}</div>}
      <div className="tsc-tools-row">
        {!slot && !vor.preview && vor.confirmed && vor.items.length > 0 && <VorSearch value={query} onChange={setQuery} />}
        {!slot && vor.canCollapse && !(searching && !vor.preview) && (
          <>
            <button type="button" className="btn-secondary btn-sm" onClick={vor.onCollapseAll}>Свернуть всё</button>
            <button type="button" className="btn-secondary btn-sm" onClick={vor.onExpandAll}>Развернуть всё</button>
          </>
        )}
        <button
          type="button"
          className="btn-secondary btn-sm tsc-files-btn"
          aria-expanded={filesOpen}
          aria-controls={filesId}
          onClick={toggleFiles}
        >
          <IconFile size={15} />
          Файлы ВОР
          {vor.filesCount > 0 && <span className="tender-tab-count">{vor.filesCount}</span>}
          <IconChevronDown size={14} />
        </button>
        <span className="tsc-spacer" />
        {canEdit && !slot && vor.confirmed && vor.hasVersions && !vor.preview && (
          <button
            type="button"
            className="btn-secondary"
            onClick={vor.onClear}
            disabled={vor.saving}
            title={selectedAll ? 'Удалить все ВОРы тендера' : `Удалить ВОР «${vor.selectedDoc}»`}
          >
            {selectedAll ? 'Удалить все ВОРы' : `Удалить «${vor.selectedDoc}»`}
          </button>
        )}
        {canEdit && !slot && vor.confirmed && (
          <label className="btn-primary estimate-import-label">
            {/* task 348: всегда «Добавить ВОР» — несколько документов могут сосуществовать (каждый со своим estimate_name). */}
            {vor.items.length > 0 || vor.preview ? '+ Добавить ВОР' : 'Импорт из Excel'}
            <input ref={vor.fileRef} type="file" accept=".xlsx,.xls" onChange={vor.onFileSelect} disabled={vor.saving} style={{ display: 'none' }} />
          </label>
        )}
      </div>

      {/* Состав ВОР ведёт EstiMat: после загрузки книги окно импорта не открывается — вместо него подсказка. */}
      {vor.importHint && (
        <div className="lv-note" role="status">
          {vor.importHint}{' '}
          <button type="button" className="btn-secondary btn-sm" onClick={vor.onDismissHint}>Скрыть</button>
        </div>
      )}

      {filesMounted && (
        <div className="tsc-files" id={filesId} hidden={!filesOpen}>
          <TenderVorRdPanel tenderId={tenderId} canEdit={canEdit} part="vor" onChange={vor.onFilesChange} refreshToken={vor.filesToken}
            onVorUploaded={canEdit ? vor.onFilesUploaded : undefined} />
        </div>
      )}

      {!vor.preview && slot ? <LiveVorCard key={`${slot.slotId}:${live.accessKey}`} summary={live.summary} summaryLoading={!!live.error}
        slot={slot} onActionMessage={setActionMessage} blockedReleaseLinks={blockedReleaseLinks} onPointerResult={onPointerResult} onBusyChange={setCardBusy} allowLoadedView={slot.links?.some(l=>l.state!=='ended')} accessKey={live.accessKey} canEdit={live.canEdit&&!batchBusy} canLoad={live.canLoad&&!batchBusy} canPrices={live.canPrices}
        onReload={live.reload} loadVersions={live.loadVersions} onLoadPending={live.onLoadPending} onLoadFailed={live.onLoadFailed} onLoaded={live.onLoaded} onPublished={live.onPublished}
        loadedConfirmed={vor.confirmed}
        loadedVersionSeq={live.loadedVersions?.get(slot.estimateName)}
        loadedCount={vor.confirmed&&slot.estimateName ? vor.items.filter(r=>(r.estimate_name||'Основная смета')===slot.estimateName).length : null}
        loadedContent={!vor.confirmed ? <div className="lv-note">Загруженный состав не подтверждён.</div> : slot.estimateName && vor.items.some(r=>(r.estimate_name||'Основная смета')===slot.estimateName) ?
          <EstimateTable items={vor.items.filter(r=>(r.estimate_name||'Основная смета')===slot.estimateName)} collapsedSections={vor.collapsed} onToggleSection={vor.onToggleSection}/> :
          <div className="lv-note">Выпуск в текущий состав не загружен или текущий состав пуст.</div>}
      /> : !vor.confirmed ? <div className="lv-note">Текущий состав ВОР не подтверждён.</div> : hasData ? (
        <EstimateTable
          items={vor.shown}
          collapsedSections={vor.collapsed}
          onToggleSection={vor.onToggleSection}
          onSwitchToDoc={selectedAll ? vor.onSelectDoc : undefined}
          query={vor.preview ? '' : query}
        />
      ) : (
        <VorEmptyState tenderId={tenderId} canEdit={canEdit} vor={vor} />
      )}
    </div>
  )
}

export default function TenderPackageSection({ sub, tenderId, canEdit, vor, rd, docs, live }) {
  if (sub === 'rd') {
    return (
      <>
        <TenderVorRdPanel tenderId={tenderId} canEdit={canEdit} part="rd" onChange={rd.onChange} refreshToken={rd.refreshToken} />
        <div className="tsc-rd-codes">
          <TenderRdCodesTab tenderId={tenderId} canEdit={canEdit} />
        </div>
      </>
    )
  }
  const docSection = DOC_SECTIONS.find((s) => s.sub === sub)
  if (docSection) {
    // Итоговая карточка раздела не имеет (CHECK в базе), поэтому includeFinal не нужен.
    return (
      <TenderDocumentsTab
        key={docSection.key}
        tenderId={tenderId}
        canEdit={canEdit}
        version={docs.version}
        onChange={docs.onChange}
        section={docSection.key}
        includeFinal={false}
        addLabel={DOC_ADD_LABEL[sub]}
        sectionsSupported={docs.sectionsSupported}
      />
    )
  }
  return <VorView key={`${tenderId}:${live?.accessKey || ''}`} tenderId={tenderId} canEdit={canEdit} vor={vor} live={live} />
}
