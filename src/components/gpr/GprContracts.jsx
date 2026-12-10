// Вкладка «ГПР»: список «Договоры подряда» — карточки с номером, датой, подрядчиком, основанием и этапами (сроки, строка ДГП, отклонение).
// Отметки по реестру: «Договор удалён из реестра», «Перенесён на другой объект» (gpr_contract_states) и «Строка ДГП отсутствует в
// действующей редакции». Этап 3в: «Изменить» и «Удалить» появляются, только когда вкладка передала onEdit / onDelete (а их — только при праве правки).
// Файл-основание договора (owner_type = 'contract') — ссылкой только при contractFiles (право «Договоры»: просмотр или правка): сервер скрывает
// такие файлы от остальных, и ссылка вела бы в «файл недоступен». Номер, дата и подрядчик видны всем. Имя файла договора в графике не хранится (basis_label — нейтральное
// «Файл договора»): с правом на файлы оно читается из s3_documents и выводится ссылкой-предпросмотром, без права — подпись «Файл договора» без ссылки и без имени.
import { useEffect, useState } from 'react'
import { loadFilesByIds } from '../../services/gpr'
import { GPR_TEXT } from './gprModel'
import { contractStateMark, contractTitle, datesText, deviationLabel } from './gprView'

function ContractBasis({ contract, file, contractFiles, run, onOpenDocument, onOpenFile }) {
  const label = contract.basis_label || ''
  if (contract.basis_document_id) {
    return <button type="button" className="gpr-link" onClick={() => run(() => onOpenDocument(contract.basis_document_id))}>{label || 'Открыть основание'}</button>
  }
  if (contract.basis_s3_document_id) {
    // Файл договора — под своим именем (оно доступно только с правом), файл объекта — под подписью из графика.
    if (!contractFiles || !file) return <span data-basis="no-access" title="Файлы договоров открывает сотрудник с правом «Договоры»">{label || 'Файл договора'}</span>
    return <button type="button" className="gpr-link" onClick={() => run(() => onOpenFile(contract.basis_s3_document_id))}>{file.owner_type === 'contract' ? file.file_name : (label || file.file_name)}</button>
  }
  if (label) return <span className="gpr-muted">Документ-основание удалён: {label}</span>
  return <span className="gpr-muted">не указано</span>
}

export default function GprContracts({ contracts, stageInfo, contractFiles = false, onOpenRow, onOpenDocument, onOpenFile, onEdit = null, onDelete = null }) {
  const [error, setError] = useState('')
  const [files, setFiles] = useState(() => new Map()) // файлы-основания: id → строка s3_documents (читаются только при праве на файлы договоров)
  useEffect(() => {
    let cancelled = false
    const ids = contracts.map((c) => c.basis_s3_document_id).filter(Boolean)
    if (!contractFiles || !ids.length) { setFiles(new Map()); return undefined }
    loadFilesByIds(ids).then((rows) => { if (!cancelled) setFiles(new Map(rows.map((r) => [r.id, r]))) }).catch(() => {})
    return () => { cancelled = true }
  }, [contractFiles, contracts])
  const run = async (action) => {
    setError('')
    try { await action() } catch (e) { setError(e.message || 'Не удалось открыть файл') }
  }
  return (
    <section className="gpr-contracts" aria-label="Договоры подряда">
      <h3 className="gpr-section-title">Договоры подряда</h3>
      {error && <p className="gpr-error" role="alert">{error}</p>}
      {contracts.length === 0 && <p className="gpr-muted">Договоров подряда в графике пока нет.</p>}
      {contracts.map((c) => {
        const mark = contractStateMark(c.state)
        return (
          <article key={c.id} className="gpr-contract" data-gpr-contract={c.id} data-state={c.state || ''}>
            <header className="gpr-contract-head">
              <div className="gpr-contract-title">
                <h4>{contractTitle(c)}</h4>
                <span className="gpr-contract-cp">{c.counterparty || 'подрядчик не указан'}</span>
                {mark && <span className={`gpr-chip gpr-chip--${mark.tone}`}>{mark.text}</span>}
              </div>
              {(onEdit || onDelete) && (
                <div className="gpr-contract-actions">
                  {onEdit && <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => onEdit(c)}>Изменить</button>}
                  {onDelete && <button type="button" className="gpr-btn gpr-btn--sm gpr-btn--danger" onClick={() => onDelete(c)}>Удалить</button>}
                </div>
              )}
            </header>
            <p className="gpr-contract-basis">Основание: <ContractBasis contract={c} file={files.get(c.basis_s3_document_id)} contractFiles={contractFiles} run={run} onOpenDocument={onOpenDocument} onOpenFile={onOpenFile} />
              {c.basis_note ? <span className="gpr-muted"> · {c.basis_note}</span> : null}</p>
            {c.stages.length ? (
              <div className="gpr-table-wrap">
                <table className="gpr-table">
                  <thead>
                    <tr><th scope="col">Этап</th><th scope="col">Срок</th><th scope="col">Работа ДГП</th><th scope="col">Отклонение</th></tr>
                  </thead>
                  <tbody>
                    {c.stages.map((st) => {
                      const info = stageInfo.get(st.id)
                      const label = deviationLabel(info?.cmp)
                      return (
                        <tr key={st.id} data-stage={st.id}>
                          <td>{st.name}</td>
                          <td className="gpr-nowrap">{datesText(st)}</td>
                          <td>
                            {info?.row
                              ? <button type="button" className="gpr-link" onClick={() => onOpenRow(st.row_key)}>{[info.row.code, info.row.name].filter(Boolean).join(' ')}</button>
                              : <span className="gpr-chip gpr-chip--warn">{GPR_TEXT.rowMissing}</span>}
                          </td>
                          <td className={info?.cmp?.deviates ? 'gpr-dev-text' : 'gpr-muted'}>{label || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : <p className="gpr-muted">Этапов нет.</p>}
          </article>
        )
      })}
    </section>
  )
}
