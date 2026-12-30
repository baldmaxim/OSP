// «Номер договора» в форме заявки «Заключение: договор подряда» (решение владельца 30.12.2026): следующий номер объекта подставляет
// сервер (useNextContractNumber), с ним создаётся договор реестра. Сменить номер может только администратор (canEdit) — это же держит
// сервер. value — номер, вписанный администратором; null — стоит подставленный. fixed — номер уже созданной заявки: только показывается.
const REASON = {
  no_code: 'У объекта нет кода для номеров договоров — заявка уйдёт без номера',
  exhausted: 'Номера договоров объекта за этот год закончились — заявка уйдёт без номера, обратитесь к администратору',
  has_contract: 'По заявке уже есть документ в «Реестре по договорам» — номер меняют там',
}

export default function ContractNumberField({ next, canEdit = false, value = null, onChange, fixed }) {
  const isFixed = fixed !== undefined
  const editable = canEdit && !isFixed && next.reason !== 'has_contract'
  const shown = isFixed ? fixed : value ?? next.number
  const typed = !isFixed && value != null && value.trim() !== next.number
  const placeholder = next.reason === 'has_contract' ? ''
    : next.reason === 'no_object' ? 'Выберите объект'
      : next.state === 'loading' ? 'Подбираем номер…' : 'Без номера'
  const hint = isFixed ? 'Меняют его в «Реестре по договорам»' : typed ? '' : REASON[next.reason] || ''
  return (
    <div className="dc-form-row" data-testid="dc-contract-number" data-state={isFixed ? 'fixed' : typed ? 'typed' : next.reason || next.state}>
      <label htmlFor="dc-contract-number">Номер договора</label>
      <input
        id="dc-contract-number"
        type="text"
        value={shown}
        readOnly={!editable}
        placeholder={placeholder}
        autoComplete="off"
        aria-describedby="dc-contract-number-hint"
        onChange={editable ? (e) => onChange(e.target.value) : undefined}
      />
      <div id="dc-contract-number-hint" className="dc-number-hint" aria-live="polite">
        {hint}
        {typed && next.number && (
          <button type="button" className="dc-drop-add" onClick={() => onChange(null)}>Подставить {next.number}</button>
        )}
        {!isFixed && !typed && next.state === 'failed' && (
          <>Номер не получен: {next.error.replace(/\.$/, '')}. <button type="button" className="dc-drop-add" onClick={() => next.reload()}>Повторить</button></>
        )}
      </div>
    </div>
  )
}
