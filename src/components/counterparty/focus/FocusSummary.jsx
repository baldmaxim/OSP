import { Notice } from '../../../shared/ui/notice'
import { IconAlert, IconCalendar } from '../../icons/ActionIcons'
import { NO_DATA, formatCalendarDate, formatStaffCount, hasValue } from './focusModel.js'

export default function FocusSummary({ company, reportDate, refreshWarning, note = null }) {
  const date = formatCalendarDate(reportDate)

  return (
    <section className="cpf-card cpf-summary" aria-label="Сводка отчёта">
      <div>
        <p className="cpf-caption">Статус организации</p>
        <p className="cpf-status">{hasValue(company.status) ? company.status : NO_DATA}</p>
        <dl className="cpf-facts">
          <div>
            <dt>Дата образования</dt>
            <dd>{formatCalendarDate(company.registeredOn)}</dd>
          </div>
          {hasValue(company.liquidatedOn) && (
            <div>
              <dt>Дата ликвидации</dt>
              <dd>{formatCalendarDate(company.liquidatedOn)}</dd>
            </div>
          )}
          <div>
            <dt>Численность</dt>
            <dd>{formatStaffCount(company.staff)}</dd>
          </div>
        </dl>
        {note && <p className="cpf-caption">{note}</p>}
      </div>
      <div className="cpf-report-date">
        <p className="cpf-inline">
          <IconCalendar />
          <span>{date === NO_DATA ? `Дата отчёта · ${NO_DATA}` : `Отчёт от ${date}`}</span>
        </p>
        {hasValue(refreshWarning) && <Notice tone="warning" icon={<IconAlert />} multiline>{refreshWarning}</Notice>}
      </div>
    </section>
  )
}
