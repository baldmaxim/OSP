import { FieldList } from '../../../shared/ui/field-list'
import { IconChevronDown } from '../../icons/ActionIcons'
import { NO_DATA, formatCalendarDate, formatExactMoney, formatImportedAt, formatNumber, formatStaffCount, sourceKind } from './focusModel.js'

export default function FocusReportDetails({ company, source }) {
  const companyFields = [
    { label: 'Наименование', value: company.name },
    { label: 'ИНН', value: company.inn },
    { label: 'КПП', value: company.kpp },
    { label: 'ОГРН/ОГРНИП', value: company.ogrn },
    { label: 'Дата образования', value: formatCalendarDate(company.registeredOn) },
    { label: 'Дата ликвидации', value: formatCalendarDate(company.liquidatedOn) },
    { label: 'Код ОКВЭД', value: company.okvedCode },
    { label: 'Вид деятельности', value: company.okvedName },
    { label: 'Категория МСП', value: company.smeCategory },
    { label: 'Среднесписочная численность', value: formatStaffCount(company.staff) },
    { label: 'Уставный капитал', value: formatExactMoney(company.authorizedCapital) },
    { label: 'Другая информация', value: company.otherInfo, multiline: true },
  ]
  const sourceFields = [
    { label: 'Вид выгрузки', value: sourceKind(source) === 'company' ? 'Карточка компании' : 'Реестр «Мои контрагенты»' },
    { label: 'Имя файла', value: source.fileName },
    { label: 'Лист', value: source.sheet },
    { label: 'Строка', value: formatNumber(source.row) },
    { label: 'Дата и время импорта', value: formatImportedAt(source.importedAt) },
  ]

  return (
    <details className="cpf-card cpf-details">
      <summary>
        <span>Реквизиты и другие сведения</span>
        <IconChevronDown />
      </summary>
      <div className="cpf-details-body">
        <FieldList fields={companyFields} emptyText={NO_DATA} />
        <h4 className="cpf-heading">Источник</h4>
        <FieldList fields={sourceFields} emptyText={NO_DATA} />
      </div>
    </details>
  )
}
