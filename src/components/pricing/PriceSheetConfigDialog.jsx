import { useMemo } from 'react'
import { getColumnPreviews } from '../../utils/parseProposalExcel'
import { PRICE_COLUMN_COUNT, PRICE_COLUMN_FIELDS, columnLetter, priceColumnDefaults } from '../../utils/priceExcelImport'

// Окно «лист Excel, диапазон строк и столбцы» перед распознаванием цен: общее для импорта цен материалов в карточке тендера
// (TenderDetailPage) и цен работ ВОР (WorkPricingPanel). Разметка и классы — прежние окна снабжения (стили — TenderDetail.css).
//   config   — { workbook, sheetNames, sheetName, startRow, endRow, columnMap, fileName }; onChange(next | updater) — как setState;
//   title    — заголовок окна; fields — поля сопоставления (по умолчанию наименование, ед. изм., цена);
//   onCancel / onConfirm — «Отмена» (и крестик) и «Распознать».
// Клик по подложке окно не закрывает — только крестик, «Отмена» и подтверждение.
export default function PriceSheetConfigDialog({
  title, config, onChange, onCancel, onConfirm, fields = PRICE_COLUMN_FIELDS, columnCount = PRICE_COLUMN_COUNT, confirmLabel = 'Распознать',
}) {
  const previews = useMemo(
    () => getColumnPreviews(config.workbook, config.sheetName, columnCount),
    [config.workbook, config.sheetName, columnCount],
  )
  const defaults = priceColumnDefaults(fields)
  return (
    <div className="modal-overlay">
      <div className="modal supply-import-modal">
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="modal-close" onClick={onCancel}>×</button>
        </div>
        <div className="supply-import-body">
          <p className="supply-import-file">
            Файл: <strong>{config.fileName}</strong> · листов: {config.sheetNames.length}
          </p>

          {config.sheetNames.length > 1 && (
            <div className="vor-import-field">
              <label>Лист Excel</label>
              <select
                value={config.sheetName}
                onChange={(e) => onChange((prev) => ({ ...prev, sheetName: e.target.value }))}
              >
                {config.sheetNames.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
          )}

          <div className="vor-import-row">
            <div className="vor-import-field">
              <label>Со строки</label>
              <input
                type="number" min="1" value={config.startRow}
                onChange={(e) => onChange((prev) => ({ ...prev, startRow: e.target.value }))}
                placeholder="1"
              />
            </div>
            <div className="vor-import-field">
              <label>По строку</label>
              <input
                type="number" min="1" value={config.endRow}
                onChange={(e) => onChange((prev) => ({ ...prev, endRow: e.target.value }))}
                placeholder="Все"
              />
            </div>
          </div>

          <div className="vor-import-section">
            <div className="vor-import-section-head">
              <span className="vor-import-section-title">Сопоставление столбцов</span>
              <button
                type="button"
                className="vor-import-reset"
                onClick={() => onChange((prev) => ({ ...prev, columnMap: { ...defaults } }))}
              >Сбросить</button>
            </div>
            <div className="vor-column-map-grid">
              {fields.map((f) => (
                <label key={f.key} className="vor-column-map-row">
                  <span className="vor-column-map-label">
                    {f.label} {f.required && <span style={{ color: '#dc2626' }}>*</span>}
                  </span>
                  <select
                    className="vor-column-map-select"
                    value={config.columnMap[f.key] ?? ''}
                    onChange={(e) => {
                      const v = e.target.value === '' ? null : Number(e.target.value)
                      onChange((prev) => ({ ...prev, columnMap: { ...prev.columnMap, [f.key]: v } }))
                    }}
                  >
                    {!f.required && <option value="">— не использовать</option>}
                    {Array.from({ length: columnCount }, (_, idx) => {
                      const preview = previews[idx]
                      return (
                        <option key={idx} value={idx}>
                          {columnLetter(idx)}{preview ? ` — ${preview}` : ''}
                        </option>
                      )
                    })}
                  </select>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="supply-import-actions">
          <button className="btn-secondary" onClick={onCancel}>Отмена</button>
          <button className="btn-primary" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  )
}
