import FilterDropdown from '../FilterDropdown'
import { DOC_CHECK_STATUS_CLASS, DOC_CHECK_STATUS_LABEL } from '../../utils/docCheckHelpers'

// Статус в окне заявки — одно поле с цветом колонки доски, по нажатию — список колонок (29.12.2026, было девять кнопок
// столбиком). Выбор пишется сразу. Без права правки и у удалённой заявки поле не открывается. Стили — .dc-status-field в
// DocCheckRequestsPage.css; список рисуется в <body>, поэтому его правила — без корня страницы.
const mark = (status) => <span className={`dc-status-mark ${DOC_CHECK_STATUS_CLASS[status] || ''}`} aria-hidden="true" />

export default function DocCheckStatusField({ status, statuses, disabled, onChange }) {
  // Статус вне справочника (ручная правка в базе) в списке не значится — поле всё равно его называет.
  const label = DOC_CHECK_STATUS_LABEL[status] || status
  return (
    <div className="dc-status-field">
      <FilterDropdown
        label=""
        keyboardNav
        ariaLabel={`Статус: ${label}`}
        listLabel="Статус"
        allLabel={label}
        value={status}
        onChange={(value) => { if (value !== status) onChange(value) }}
        options={statuses}
        formatTrigger={(text) => <>{mark(status)}<span>{text}</span></>}
        renderOption={(o) => <span className="dc-status-option">{mark(o.value)}<span>{o.label}</span></span>}
        disabled={disabled}
        className={`dc-status-picker ${DOC_CHECK_STATUS_CLASS[status] || ''}`}
      />
    </div>
  )
}
