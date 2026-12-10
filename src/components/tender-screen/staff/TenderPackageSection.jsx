import { useId, useState } from 'react'
import { IconChevronDown, IconFile } from '../../icons/ActionIcons'
import TenderVorRdPanel from '../../TenderVorRdPanel'
import TenderRdCodesTab from '../../TenderRdCodesTab'
import TenderDocumentsTab from '../../TenderDocumentsTab'
import { DocTabsTree, EstimateTable } from './TenderEstimateTable'
import { DOC_SECTIONS } from '../../../utils/tenderScreenModel'

// Вкладка «Тендерный пакет» (2.1) экрана тендера сотрудника: подвкладки «ВОР», «РД», «ТЗ», «График», «БСМ». Разметка перенесена из
// TenderDetailPage; данные, обработчики и права — у страницы (props):
//   sub — выбранная подвкладка; tenderId; canEdit — правка «Тендеров»;
//   vor — состояние ВОР: items (все позиции), docNames, selectedDoc / onSelectDoc, shown (позиции таблицы), preview (распознанные,
//     но не сохранённые позиции или null), collapsed / onToggleSection / canCollapse / onCollapseAll / onExpandAll (разделы таблицы),
//     onExport(doc) — xlsx выбранного ВОР ('all' — «Объединённый»), onClear, fileRef / onFileSelect (импорт Excel), onCancelPreview,
//     onSave / saving, filesCount / onFilesChange (файлы ВОР), filesToken — счётчик «файлы изменили снаружи» (окно «Документы (N)»);
//   rd — { onChange, refreshToken } после правки файлов РД / то же для панели «РД»;
//   docs — { version, onChange, sectionsSupported } для таблиц ТЗ / График / БСМ.
// Файлы ВОР («Файлы ВОР ▾») и РД — на общей панели TenderVorRdPanel (part), «Шифр РД» — под файлами РД.

// Подвкладки документов тендера: ключ подвкладки → раздел в базе, подпись кнопки добавления.
const DOC_ADD_LABEL = { tz: 'Добавить ТЗ', graph: 'Добавить график', bsm: 'Добавить БСМ' }

function VorView({ tenderId, canEdit, vor }) {
  const filesId = useId()
  const [filesOpen, setFilesOpen] = useState(false)
  // Панель файлов монтируем при первом раскрытии (до него лишних выборок нет) и дальше держим скрытой.
  const [filesMounted, setFilesMounted] = useState(false)
  const hasData = !!vor.preview || vor.items.length > 0
  const selectedAll = vor.selectedDoc === 'all'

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
            <button type="button" className="btn-primary" onClick={vor.onSave} disabled={vor.saving}>
              {vor.saving ? 'Сохранение…' : 'Сохранить ВОР в тендер'}
            </button>
          </div>
        </div>
      )}

      {/* task 348: документы ВОР — переключение между ними и «Объединённый» (агрегированный из всех документов); у каждого —
          значок xlsx. Скрыто во время предпросмотра: там показывается ещё не сохранённый документ. */}
      {!vor.preview && vor.items.length > 0 && (
        <DocTabsTree
          docNames={vor.docNames}
          estimateItems={vor.items}
          selected={vor.selectedDoc}
          onSelect={vor.onSelectDoc}
          onExport={vor.onExport}
        />
      )}

      <div className="tsc-tools-row">
        {vor.canCollapse && (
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
        {canEdit && vor.items.length > 0 && !vor.preview && (
          <button
            type="button"
            className="btn-secondary"
            onClick={vor.onClear}
            title={selectedAll ? 'Удалить все ВОРы тендера' : `Удалить ВОР «${vor.selectedDoc}»`}
          >
            {selectedAll ? 'Удалить все ВОРы' : `Удалить «${vor.selectedDoc}»`}
          </button>
        )}
        {canEdit && (
          <label className="btn-primary estimate-import-label">
            {/* task 348: всегда «Добавить ВОР» — несколько документов могут сосуществовать (каждый со своим estimate_name). */}
            {vor.items.length > 0 || vor.preview ? '+ Добавить ВОР' : 'Импорт из Excel'}
            <input ref={vor.fileRef} type="file" accept=".xlsx,.xls" onChange={vor.onFileSelect} style={{ display: 'none' }} />
          </label>
        )}
      </div>

      {filesMounted && (
        <div className="tsc-files" id={filesId} hidden={!filesOpen}>
          <TenderVorRdPanel tenderId={tenderId} canEdit={canEdit} part="vor" onChange={vor.onFilesChange} refreshToken={vor.filesToken} />
        </div>
      )}

      {hasData ? (
        <EstimateTable
          items={vor.shown}
          collapsedSections={vor.collapsed}
          onToggleSection={vor.onToggleSection}
          onSwitchToDoc={selectedAll ? vor.onSelectDoc : undefined}
        />
      ) : (
        <div className="empty-state">
          <p>ВОР ещё не загружен</p>
          <p className="hint">
            Нажмите «Импорт из Excel» и загрузите исходный ВОР.
            Ожидаемые столбцы: A — № п/п, B — КОД, C — Наименование затрат,
            D — Ед. изм., E — Объём по виду работ, F — Общий расход.
          </p>
        </div>
      )}
    </div>
  )
}

export default function TenderPackageSection({ sub, tenderId, canEdit, vor, rd, docs }) {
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
  return <VorView tenderId={tenderId} canEdit={canEdit} vor={vor} />
}
