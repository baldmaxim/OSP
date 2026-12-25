// Подвкладка «Реквизиты»: наименования, коды, ОКВЭД, адреса (и бывшие), банки, численность и зарплата, статистика, даты внесения сведений,
// источник отчёта и замечания разбора. Телефоны, почта и сайты — здесь, только пока сайтов нет: вместе с сайтами они на вкладке «Сайты».
import { FieldList } from '../../../shared/ui/field-list'
import FocusDataTable from './FocusDataTable'
import { Fields, FocusCard, dated, joined, present } from './FocusFields'
import {
  KEPT_SECTIONS, TRUNCATION_KEYS, formatDay, joinNotes, keptNote, listNote, otherTruncationNotes, registryDatesNote, truncationNote,
} from './focusDetailsModel.js'
import { NO_DATA, formatCalendarDate, formatExactMoney, formatImportedAt, formatNumber, formatStaffCount, sourceKind } from './focusModel.js'

// «Адрес (с 01.02.2020, первая запись 03.04.2018)».
function addressText({ address, since, firstRecordAt }) {
  if (!address) return null
  const dates = [since && `с ${formatCalendarDate(since)}`, firstRecordAt && `первая запись ${formatCalendarDate(firstRecordAt)}`].filter(Boolean)
  return dates.length > 0 ? `${address} (${dates.join(', ')})` : address
}

const CODES = [
  ['okpo', 'ОКПО'], ['okato', 'ОКАТО'], ['oktmo', 'ОКТМО'], ['okopf', 'ОКОПФ'], ['okogu', 'ОКОГУ'], ['okfs', 'ОКФС'],
  ['sfr', 'Рег. номер СФР'], ['pfr', 'Рег. номер ПФР'], ['fss', 'Рег. номер ФСС'], ['foms', 'Рег. номер ФОМС'],
]

function Requisites({ report, details }) {
  const { company } = report
  const kept = keptNote(report, KEPT_SECTIONS.requisites)
  const fields = [
    { label: 'Наименование', value: company.name },
    { label: 'Полное наименование', value: company.fullName },
    ...(details?.names.short ? [{ label: 'Краткое наименование по выгрузке', value: details.names.short }] : []),
    ...(details?.names.foreign ? [{ label: 'Иностранное наименование', value: details.names.foreign }] : []),
    { label: 'ИНН', value: company.inn },
    { label: 'КПП', value: company.kpp },
    ...(details?.kpp ? [{ label: 'КПП по выгрузке', value: details.kpp }] : []),
    { label: 'ОГРН/ОГРНИП', value: company.ogrn },
    { label: 'Дата образования', value: formatCalendarDate(company.registeredOn) },
    { label: 'Дата ликвидации', value: formatCalendarDate(company.liquidatedOn) },
    { label: 'Код ОКВЭД', value: company.okvedCode },
    { label: 'Вид деятельности', value: company.okvedName },
    { label: 'Категория МСП', value: company.smeCategory },
    { label: 'Среднесписочная численность', value: formatStaffCount(company.staff) },
    { label: 'Уставный капитал', value: formatExactMoney(company.authorizedCapital) },
  ]
  const datesNote = details && registryDatesNote(details, [['names.short', 'краткое наименование'], ['kpp', 'КПП по выгрузке']])
  return (
    <FocusCard title="Реквизиты">
      {kept && <p className="cpf-caption">{kept}</p>}
      <FieldList fields={fields} emptyText={NO_DATA} />
      {datesNote && <p className="cpf-note">{datesNote}</p>}
    </FocusCard>
  )
}

function Contacts({ details }) {
  const { contacts, registration, formerAddresses, taxOffice } = details
  const main = present([
    { label: 'Адрес', value: addressText({ address: contacts.address, since: contacts.addressSince, firstRecordAt: contacts.addressFirstRecordAt }), multiline: true },
    { label: 'Телефоны', value: joined(contacts.phones), multiline: true },
    { label: 'Электронная почта', value: joined(contacts.emails), multiline: true },
    { label: 'Сайты', value: joined(contacts.sites), multiline: true },
    { label: 'Налоговый орган', value: taxOffice, multiline: true },
    { label: 'Код органа регистрации', value: registration.authorityCode },
    { label: 'Код налогового органа', value: registration.taxAuthorityCode },
    { label: 'Дата постановки на налоговый учёт', value: dated(registration.taxRegisteredAt) },
  ])
  if (main.length === 0 && formerAddresses.length === 0) return null
  const note = joinNotes(
    registryDatesNote(details, [
      ['contacts.address', 'адрес'], ['contacts.phones', 'телефоны'], ['contacts.sites', 'сайты'], ['formerAddresses', 'бывшие адреса'],
      ['taxOffice', 'налоговый орган'],
    ]),
    listNote(details, 'contacts.phones', contacts.phones.length),
    listNote(details, 'contacts.emails', contacts.emails.length),
    listNote(details, 'contacts.sites', contacts.sites.length),
  )
  return (
    <FocusCard title="Контакты и регистрация">
      <Fields fields={main} />
      <FocusDataTable
        caption="Бывшие адреса"
        rows={formerAddresses}
        hideEmpty
        note={listNote(details, 'formerAddresses', formerAddresses.length)}
        columns={[
          { key: 'address', label: 'Адрес', multiline: true },
          { key: 'since', label: 'С даты', render: (r) => formatDay(r.since) },
          { key: 'firstRecordAt', label: 'Первая запись', render: (r) => formatDay(r.firstRecordAt) },
        ]}
      />
      {note && <p className="cpf-note">{note}</p>}
    </FocusCard>
  )
}

function Codes({ details }) {
  const codes = present(CODES.map(([key, label]) => ({ label, value: details.codes[key] })))
  if (codes.length === 0 && details.okvedExtra.length === 0) return null
  const datesNote = registryDatesNote(details, CODES.map(([key, label]) => [`codes.${key}`, label]))
  return (
    <FocusCard title="Коды и виды деятельности">
      <Fields fields={codes} />
      {datesNote && <p className="cpf-note">{datesNote}</p>}
      <FocusDataTable
        caption="Дополнительные виды деятельности (ОКВЭД)"
        rows={details.okvedExtra}
        note={truncationNote(details, TRUNCATION_KEYS.okvedExtra, details.okvedExtra.length)}
        columns={[{ key: 'code', label: 'Код' }, { key: 'name', label: 'Вид деятельности', multiline: true }]}
      />
    </FocusCard>
  )
}

function Staff({ details }) {
  const { bankAccounts, staff, statistics } = details
  if (bankAccounts.length === 0 && staff.length === 0 && statistics.length === 0) return null
  const statisticsNote = truncationNote(details, TRUNCATION_KEYS.statistics, statistics.length)
  return (
    <FocusCard title="Банки, численность и статистика">
      <FocusDataTable
        caption="Банки из выгрузки"
        rows={bankAccounts}
        note={truncationNote(details, TRUNCATION_KEYS.bankAccounts, bankAccounts.length)}
        columns={[{ key: 'bank', label: 'Банк' }, { key: 'note', label: 'Примечание', multiline: true }]}
      />
      <FocusDataTable
        caption="Численность и заработная плата"
        rows={staff}
        note={truncationNote(details, TRUNCATION_KEYS.staff, staff.length)}
        columns={[
          { key: 'year', label: 'Год', render: (r) => (r.year == null ? null : String(r.year)) },
          { key: 'headcount', label: 'Среднесписочная численность, чел.', num: true },
          { key: 'avgSalaryRub', label: 'Средняя заработная плата, ₽', num: true },
        ]}
      />
      {statistics.length > 0 && (
        <div className="cpf-table-block">
          <h5 className="cpf-subheading">Статистика</h5>
          <ul className="cpf-plain-list">{statistics.map((line, index) => <li key={index}>{line}</li>)}</ul>
          {statisticsNote && <p className="cpf-note">{statisticsNote}</p>}
        </div>
      )}
    </FocusCard>
  )
}

function RecordDates({ details }) {
  if (details.recordDates.length === 0) return null
  return (
    <FocusCard title="Даты внесения сведений">
      <FocusDataTable
        caption="По полям выгрузки"
        rows={details.recordDates}
        hideEmpty
        note={truncationNote(details, TRUNCATION_KEYS.recordDates, details.recordDates.length)}
        columns={[
          { key: 'label', label: 'Поле' },
          { key: 'value', label: 'Значение из файла', multiline: true },
          { key: 'since', label: 'Дата внесения сведений', render: (r) => formatDay(r.since) },
          { key: 'firstRecordAt', label: 'Дата первой записи', render: (r) => formatDay(r.firstRecordAt) },
        ]}
      />
    </FocusCard>
  )
}

function Warnings({ details }) {
  const notes = otherTruncationNotes(details)
  if (details.warnings.length === 0 && notes.length === 0) return null
  const warningsNote = truncationNote(details, TRUNCATION_KEYS.warnings, details.warnings.length)
  return (
    <FocusCard title="Замечания разбора файла">
      <ul className="cpf-plain-list">{[...details.warnings, ...notes].map((line, index) => <li key={index}>{line}</li>)}</ul>
      {warningsNote && <p className="cpf-note">{warningsNote}</p>}
    </FocusCard>
  )
}

// details — без контактов, ушедших на вкладку «Сайты»; parsed — сведения как разобраны: по ним замечания разбора.
export default function FocusRequisitesTab({ report, details, parsed }) {
  const { source } = report
  const sourceFields = [
    { label: 'Вид выгрузки', value: sourceKind(source) === 'company' ? 'Карточка компании' : 'Реестр «Мои контрагенты»' },
    { label: 'Имя файла', value: source.fileName },
    { label: 'Лист', value: source.sheet },
    { label: 'Строка', value: formatNumber(source.row) },
    { label: 'Дата и время импорта', value: formatImportedAt(source.importedAt) },
  ]
  return (
    <>
      <Requisites report={report} details={details} />
      {details && (
        <>
          <Contacts details={details} />
          <Codes details={details} />
          <Staff details={details} />
          <RecordDates details={details} />
        </>
      )}
      <FocusCard title="Источник отчёта">
        <FieldList fields={sourceFields} emptyText={NO_DATA} />
      </FocusCard>
      {parsed && <Warnings details={parsed} />}
    </>
  )
}
