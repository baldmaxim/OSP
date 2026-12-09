import { useState } from 'react'
import { formatAmount } from '../../utils/money'
import { exactPrice } from '../../utils/workPricingModel'

const REASON = {
  absent: 'нет такой работы в ВОР',
  unit: 'в ВОР другая ед. изм.',
  ambiguous: 'в ВОР несколько работ с этим наименованием, а в файле нет ед. изм.',
}

// Отчёт по загрузке цен работ из Excel в один ВОР (WorkPricingPanel): новые, без изменений, требующие решения и те, которых нет в ВОР.
// Разметка и стили — окно отчёта импорта цен материалов (TenderDetail.css: supply-import-*, supply-conflict-*). Цена, которая в ВОР уже
// стоит и отличается от файла, без согласия не меняется: по умолчанию у каждой строки «Оставить». onApply(decisions) — { индекс: 'keep' | 'update' }.
export default function WorkImportReport({ report, busy, onCancel, onApply }) {
  const { fileName, docName, totalParsed, totalsSkipped, newItems, sameItems, conflictItems, unmatched } = report
  const [decisions, setDecisions] = useState(() => Object.fromEntries(conflictItems.map((_, i) => [i, 'keep'])))
  const decideAll = (d) => setDecisions(Object.fromEntries(conflictItems.map((_, i) => [i, d])))
  const set = (i, d) => setDecisions((prev) => ({ ...prev, [i]: d }))
  return (
    <div className="modal-overlay">
      <div className="modal supply-import-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Цены работ — «${docName}»`}>
        <div className="modal-header">
          <h3>Цены работ — «{docName}»</h3>
          <button className="modal-close" onClick={onCancel} aria-label="Закрыть">×</button>
        </div>
        <div className="supply-import-body">
          <p className="supply-import-file">
            Файл: <strong>{fileName}</strong> · найдено цен: {totalParsed}
            {totalsSkipped > 0 && <> · итоговых строк пропущено: {totalsSkipped}</>}
          </p>
          <div className="supply-import-stats">
            <div className="supply-stat new">
              <span className="supply-stat-value">{newItems.length}</span>
              <span className="supply-stat-label">Новых</span>
            </div>
            <div className="supply-stat same">
              <span className="supply-stat-value">{sameItems.length}</span>
              <span className="supply-stat-label">Без изменений</span>
            </div>
            <div className="supply-stat conflict">
              <span className="supply-stat-value">{conflictItems.length}</span>
              <span className="supply-stat-label">Требуют решения</span>
            </div>
          </div>

          {newItems.length > 0 && (
            <div className="supply-import-section">
              <h4>Новые цены ({newItems.length})</h4>
              <p className="supply-import-hint">Будут добавлены автоматически.</p>
              <div className="supply-new-list">
                {newItems.slice(0, 6).map((it) => (
                  <div key={it.position.key} className="supply-new-row">
                    <span className="supply-new-name" title={it.position.name}>{it.position.name}</span>
                    <span className="supply-new-price">{formatAmount(it.price)}</span>
                  </div>
                ))}
                {newItems.length > 6 && <div className="supply-more">…и ещё {newItems.length - 6}</div>}
              </div>
            </div>
          )}

          {conflictItems.length > 0 && (
            <div className="supply-import-section">
              <h4>Изменение цены ({conflictItems.length})</h4>
              <p className="supply-import-hint">Цена уже стоит и отличается от файла. Пока вы не выберете «Обновить», она не изменится.</p>
              <div className="supply-conflict-bulk">
                <button className="btn-secondary btn-sm" onClick={() => decideAll('update')}>Обновить все</button>
                <button className="btn-secondary btn-sm" onClick={() => decideAll('keep')}>Оставить все</button>
              </div>
              <div className="supply-conflict-list">
                <div className="supply-conflict-row supply-conflict-head">
                  <span className="sc-name">Наименование</span>
                  <span className="sc-old">Текущая</span>
                  <span className="sc-new">Новая</span>
                  <span className="sc-diff">Разница</span>
                  <span className="sc-act">Действие</span>
                </div>
                {conflictItems.map((it, idx) => (
                  <div key={it.position.key} className={`supply-conflict-row ${decisions[idx]}`}>
                    <span className="sc-name" title={it.position.name}>{it.position.name}</span>
                    <span className="sc-old">{formatAmount(exactPrice(it.rate))}</span>
                    <span className="sc-new">{formatAmount(it.price)}</span>
                    <span className={`sc-diff ${it.difference > 0 ? 'up' : 'down'}`}>
                      {it.difference > 0 ? '+' : ''}{formatAmount(it.difference)}
                      <small> ({it.percentDiff > 0 ? '+' : ''}{it.percentDiff.toFixed(1)}%)</small>
                    </span>
                    <span className="sc-act">
                      <label className={decisions[idx] === 'keep' ? 'selected' : ''}>
                        <input type="radio" name={`wc-${idx}`} checked={decisions[idx] === 'keep'} onChange={() => set(idx, 'keep')} />Оставить
                      </label>
                      <label className={decisions[idx] === 'update' ? 'selected' : ''}>
                        <input type="radio" name={`wc-${idx}`} checked={decisions[idx] === 'update'} onChange={() => set(idx, 'update')} />Обновить
                      </label>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {unmatched.length > 0 && (
            <div className="supply-import-section">
              <h4>Нет в ВОР ({unmatched.length})</h4>
              <p className="supply-import-hint">Этих строк файла не найдено среди работ ВОР «{docName}» — они не загружаются.</p>
              <div className="supply-new-list">
                {unmatched.slice(0, 6).map((it, i) => (
                  <div key={`${it.name}-${i}`} className="supply-new-row">
                    <span className="supply-new-name" title={it.name}>{it.name}{it.unit ? `, ${it.unit}` : ''}</span>
                    <span className="supply-new-price">{REASON[it.reason] || ''}</span>
                  </div>
                ))}
                {unmatched.length > 6 && <div className="supply-more">…и ещё {unmatched.length - 6}</div>}
              </div>
            </div>
          )}
        </div>
        <div className="supply-import-actions">
          <button className="btn-secondary" onClick={onCancel} disabled={busy}>Отмена</button>
          <button className="btn-primary" onClick={() => onApply(decisions)} disabled={busy}>{busy ? 'Применение…' : 'Применить'}</button>
        </div>
      </div>
    </div>
  )
}
