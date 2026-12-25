import { useMemo, useState } from 'react'
import FilterDropdown from '../FilterDropdown'
import AutoGrowTextarea from '../AutoGrowTextarea'
import ContractAppendices from './ContractAppendices'
import InlineDateCell from './InlineDateCell'
import { LAWYER_FIELD, lawyerOptions, shownLawyerId } from '../../utils/contractLawyer'
import { STATUS_OPTIONS } from '../../utils/contractStatus'
import { isContractOverdue } from '../../utils/contractOverdue'
import { formatPersonShortName } from '../../utils/personName'
import { saveContractField, saveContractStatus } from '../../services/contractFields'
import { isAmendment } from '../../utils/contractAmendments'
import './ContractLawyerTab.css'

// Вкладка «Работа юриста» карточки договора и ДС (18.12.2026: раньше это была область раскрытой строки реестра). Статус
// (выпадающий список; у удалённого документа — бейдж «Удалён»), юрист (только юристы ОСП), «Принят в работу», «План.
// подписания» с отметкой «Просрочено», «Примечание юриста» (то же поле contracts.notes; сохраняется по уходу фокуса;
// руководителю строительства не видно) и приложения документа.
//
//   contract      — документ как он показан в карточке (по нему видно, изменилось ли значение);
//   employees     — справочник юристов ОСП (employeesById) — выбор юриста и подпись в «Истории»;
//   canEdit       — право правки раздела «Договоры» и документ не удалён; без него — всё только чтением;
//   hideNotes     — примечание юриста и примечания приложений скрыты (руководитель строительства);
//   actorName     — ФИО автора для «Истории»;
//   labelIds(текст) — ID документов в сообщениях базы → ID для человека (131.1);
//   onPatch(id, поля) — запись в contracts прошла: карточка обновляет шапку и показанные значения сразу (id — документ записи);
//   onWritten()   — запись прошла вместе с «Историей»: карточка перечитывает «Историю» и дерево ДС.
// Запись и «История» — services/contractFields (одна реализация с реестром). Сбой — сообщением (alert), как в реестре.
// Разметка — два блока подряд; страница оборачивает их сеткой вкладок (.contract-detail-grid.cl-tab).

export default function ContractLawyerTab({ contract, employees, canEdit = false, hideNotes = false, actorName = null, labelIds = (text) => text, onPatch, onWritten }) {
  const [noteSaving, setNoteSaving] = useState(false)
  const deleted = !!contract.deleted_at
  const ro = !canEdit || deleted
  const overdue = !deleted && isContractOverdue(contract)
  const isAmendmentDoc = isAmendment(contract)
  const lawyerChoices = useMemo(() => [{ value: '', label: '—' }, ...lawyerOptions(employees)], [employees])

  // Правка поля договора: true — записано (или писать было нечего), false — сообщение показано, не записано.
  const saveField = async (field, value) => {
    const res = await saveContractField({
      contractId: contract.id,
      field,
      value,
      contract,
      employees,
      actorName,
      onSaved: (saved) => onPatch?.(contract.id, { [field]: saved }),
    })
    if (!res.ok) {
      alert(labelIds(res.message))
      return false
    }
    if (res.changed) await onWritten?.()
    return true
  }

  const saveStatus = async (status) => {
    const res = await saveContractStatus({ contractId: contract.id, status, oldStatus: contract.status, actorName })
    if (!res.ok) {
      alert(labelIds(res.message))
      return
    }
    onPatch?.(contract.id, { status })
    await onWritten?.()
  }

  // Сохранение примечания юриста по уходу фокуса, с индикатором «Сохранение…».
  const saveNote = async (rawValue) => {
    const next = (rawValue || '').trim()
    if ((contract.notes || '') === next) return
    setNoteSaving(true)
    try {
      await saveField('notes', next)
    } finally {
      setNoteSaving(false)
    }
  }

  return (
    <>
      <section className="contract-section contract-section-wide" aria-label="Работа юриста">
        <h3>Работа юриста</h3>
        <div className="ce2-fields">
          <div className="ce2-field ce2-field-status">
            <span className="ce2-label">Статус</span>
            {deleted ? (
              <span className="status-badge status-deleted">Удалён</span>
            ) : (
              <FilterDropdown
                className="status-fdrop"
                label=""
                value={contract.status || 'new_request'}
                onChange={saveStatus}
                options={STATUS_OPTIONS}
                disabled={!canEdit}
                formatTrigger={(lbl) => {
                  const opt = STATUS_OPTIONS.find(o => o.label === lbl)
                  return (
                    <span className={`status-badge ${opt?.className || ''}`} title={lbl}>
                      {opt?.short || lbl}
                    </span>
                  )
                }}
                renderOption={(o) => <span className={`status-badge ${o.className || ''}`}>{o.label}</span>}
              />
            )}
          </div>
          <div className="ce2-field ce2-field-lawyer">
            <span className="ce2-label">Юрист</span>
            <FilterDropdown
              label=""
              value={shownLawyerId(contract, employees)}
              onChange={(v) => saveField(LAWYER_FIELD, v)}
              options={lawyerChoices}
              searchable
              searchPlaceholder="Поиск юриста…"
              allLabel="—"
              formatTrigger={formatPersonShortName}
              disabled={ro}
            />
          </div>
          <div className="ce2-field ce2-field-accepted">
            <span className="ce2-label">Принят в работу</span>
            <InlineDateCell
              value={contract.accepted_date}
              onChange={(v) => saveField('accepted_date', v)}
              disabled={ro}
            />
          </div>
          <div className={`ce2-field ce2-field-planned${overdue ? ' is-overdue' : ''}`}>
            <span className="ce2-label">План. подписания</span>
            <InlineDateCell
              value={contract.signed_date}
              onChange={(v) => saveField('signed_date', v)}
              disabled={ro}
              overdue={overdue}
            />
            {overdue && <span className="overdue-note">Просрочено</span>}
          </div>
          {!hideNotes && (
            <div className="ce2-field ce2-field-note">
              <span className="ce2-label">
                Примечание юриста
                {noteSaving && <span className="ce-saving">Сохранение…</span>}
              </span>
              {!ro ? (
                <AutoGrowTextarea
                  className="ce-note"
                  minHeight={34}
                  defaultValue={contract.notes || ''}
                  placeholder={isAmendmentDoc ? 'Добавьте примечание по ДС' : 'Добавьте примечание по договору'}
                  onBlur={(e) => saveNote(e.target.value)}
                />
              ) : contract.notes ? (
                <div className="ce-note-ro">{contract.notes}</div>
              ) : (
                <div className="ce-empty">Примечание пока не заполнено</div>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="contract-section contract-section-wide">
        <ContractAppendices
          contractId={contract.id}
          isAmendment={isAmendmentDoc}
          canEdit={!ro}
          hideNotes={hideNotes}
        />
      </section>
    </>
  )
}
