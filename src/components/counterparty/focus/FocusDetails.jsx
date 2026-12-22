import { useMemo, useState } from 'react'
import { FieldList } from '../../../shared/ui/field-list'
import { IconChevronDown } from '../../icons/ActionIcons'
import FocusDataTable from './FocusDataTable'
import {
  TRUNCATION_KEYS, axisTruncationNote, detailSections, financeForms, formatAmount, formatDay, formatPeriod, formatPercent, formatRubles, joinNotes, truncationNote,
} from './focusDetailsModel.js'
import { detailsHeading, formatCalendarDate, normalizeDetails } from './focusModel.js'

const EMPTY = '—'

// Поля списка «подпись — значение»: только непустые (раздел сам не показывается, если пустым оказалось всё).
const present = (fields) => fields.filter(({ value }) => value != null && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0))
const joined = (list) => (list.length > 0 ? list.join('\n') : null)
const dated = (value) => (value ? formatCalendarDate(value) : null)
const withDate = (text, since) => (text && since ? `${text} (с ${formatCalendarDate(since)})` : text)

function Fields({ fields }) {
  const shown = present(fields)
  return shown.length > 0 ? <FieldList fields={shown} emptyText={EMPTY} /> : null
}

// Подпись о сокращённом списке с названием («Телефоны: Показано 50 из 80 …»); не сокращён — null.
const labelled = (label, note) => (note ? `${label}: ${note}` : null)

function Contacts({ d }) {
  const { contacts } = d
  const note = joinNotes(
    labelled('Телефоны', truncationNote(d, TRUNCATION_KEYS.phones, contacts.phones.length)),
    labelled('Почты', truncationNote(d, TRUNCATION_KEYS.emails, contacts.emails.length)),
    labelled('Сайты', truncationNote(d, TRUNCATION_KEYS.sites, contacts.sites.length)),
    labelled('Списки', truncationNote(d, TRUNCATION_KEYS.lists, d.lists.length)),
  )
  return (
    <>
      <Fields
        fields={[
          { label: 'Адрес', value: withDate(contacts.address, contacts.addressSince), multiline: true },
          { label: 'Телефоны', value: joined(contacts.phones), multiline: true },
          { label: 'Электронная почта', value: joined(contacts.emails), multiline: true },
          { label: 'Сайты', value: joined(contacts.sites), multiline: true },
          { label: 'Иностранное наименование', value: d.names.foreign },
          { label: 'Код органа регистрации', value: d.registration.authorityCode },
          { label: 'Код налогового органа', value: d.registration.taxAuthorityCode },
          { label: 'Дата постановки на налоговый учёт', value: dated(d.registration.taxRegisteredAt) },
          { label: 'Входит в списки', value: joined(d.lists), multiline: true },
        ]}
      />
      {note && <p className="cpf-note">{note}</p>}
    </>
  )
}

function People({ d }) {
  return (
    <>
      <FocusDataTable
        caption="Руководители"
        rows={d.heads}
        note={truncationNote(d, TRUNCATION_KEYS.heads, d.heads.length)}
        columns={[
          { key: 'position', label: 'Должность' },
          { key: 'name', label: 'ФИО' },
          { key: 'inn', label: 'ИНН' },
          { key: 'since', label: 'С даты', render: (r) => formatDay(r.since) },
        ]}
      />
      <FocusDataTable
        caption="Учредители и участники"
        rows={d.founders}
        note={truncationNote(d, TRUNCATION_KEYS.founders, d.founders.length)}
        columns={[
          { key: 'name', label: 'Наименование / ФИО' },
          { key: 'inn', label: 'ИНН' },
          { key: 'ogrn', label: 'ОГРН' },
          { key: 'sharePercent', label: 'Доля', num: true, render: (r) => formatPercent(r.sharePercent) },
          { key: 'amountRub', label: 'Сумма, ₽', num: true },
          { key: 'since', label: 'С даты', render: (r) => formatDay(r.since) },
        ]}
      />
      <FocusDataTable
        caption="Конечные владельцы"
        rows={d.owners}
        note={truncationNote(d, TRUNCATION_KEYS.owners, d.owners.length)}
        columns={[
          { key: 'name', label: 'Наименование / ФИО' },
          { key: 'inn', label: 'ИНН' },
          { key: 'sharePercent', label: 'Доля', num: true, render: (r) => formatPercent(r.sharePercent) },
        ]}
      />
    </>
  )
}

function Codes({ d }) {
  return (
    <>
      <Fields
        fields={[
          { label: 'ОКПО', value: d.codes.okpo },
          { label: 'ОКАТО', value: d.codes.okato },
          { label: 'ОКТМО', value: d.codes.oktmo },
          { label: 'ОКОПФ', value: d.codes.okopf },
          { label: 'ОКОГУ', value: d.codes.okogu },
          { label: 'ОКФС', value: d.codes.okfs },
          { label: 'Код СФР', value: d.codes.sfr },
        ]}
      />
      <FocusDataTable
        caption="Дополнительные виды деятельности (ОКВЭД)"
        rows={d.okvedExtra}
        note={truncationNote(d, TRUNCATION_KEYS.okvedExtra, d.okvedExtra.length)}
        columns={[{ key: 'code', label: 'Код' }, { key: 'name', label: 'Вид деятельности' }]}
      />
    </>
  )
}

function Bank({ d }) {
  return (
    <FocusDataTable
      caption="Банки из выгрузки"
      rows={d.bankAccounts}
      note={truncationNote(d, TRUNCATION_KEYS.bankAccounts, d.bankAccounts.length)}
      columns={[{ key: 'bank', label: 'Банк' }, { key: 'note', label: 'Примечание' }]}
    />
  )
}

function Staff({ d }) {
  return (
    <>
      <FocusDataTable
        caption="Численность и заработная плата"
        rows={d.staff}
        note={truncationNote(d, TRUNCATION_KEYS.staff, d.staff.length)}
        columns={[
          { key: 'year', label: 'Год', render: (r) => (r.year == null ? null : String(r.year)) },
          { key: 'headcount', label: 'Среднесписочная численность, чел.', num: true },
          { key: 'avgSalaryRub', label: 'Средняя заработная плата, ₽', num: true },
        ]}
      />
      {d.statistics.length > 0 && (
        <div className="cpf-table-block">
          <h5 className="cpf-subheading">Статистика</h5>
          <ul className="cpf-plain-list">{d.statistics.map((line, index) => <li key={index}>{line}</li>)}</ul>
          {truncationNote(d, TRUNCATION_KEYS.statistics, d.statistics.length) && <p className="cpf-note">{truncationNote(d, TRUNCATION_KEYS.statistics, d.statistics.length)}</p>}
        </div>
      )}
    </>
  )
}

// Таблица «строка × годы»: годы — столбцы в порядке выгрузки.
const byAxis = (axis, format = (key) => String(key)) => axis.map((key) => ({ key: `v${key}`, label: format(key), num: true, render: (r) => r.values[key] ?? null }))

function Finance({ d }) {
  const { fns } = d
  const financeNote = joinNotes(
    axisTruncationNote(d, 'finance.years', d.finance.years.length, 'лет'),
    truncationNote(d, TRUNCATION_KEYS.financeRows, d.finance.rows.length),
  )
  const fnsFields = present([
    { label: fns.year ? `Доходы по данным ФНС за ${fns.year} год, тыс. руб.` : 'Доходы по данным ФНС, тыс. руб.', value: fns.incomeThousandRub == null ? null : formatAmount(fns.incomeThousandRub) },
    { label: fns.year ? `Расходы по данным ФНС за ${fns.year} год, тыс. руб.` : 'Расходы по данным ФНС, тыс. руб.', value: fns.expensesThousandRub == null ? null : formatAmount(fns.expensesThousandRub) },
  ])
  return (
    <>
      {fnsFields.length > 0 && <FieldList fields={fnsFields} emptyText={EMPTY} />}
      {financeForms(d.finance).map(({ form, title, rows }) => (
        <FocusDataTable
          key={form}
          caption={`${title}, тыс. руб. (значение на конец года)`}
          rows={rows}
          limit={200}
          columns={[{ key: 'code', label: 'Код' }, { key: 'name', label: 'Показатель' }, ...byAxis(d.finance.years)]}
        />
      ))}
      {financeNote && <p className="cpf-note">{financeNote}</p>}
    </>
  )
}

function Taxes({ d }) {
  return (
    <>
      <FocusDataTable
        caption="Уплаченные налоги и сборы, ₽"
        rows={d.taxesPaid.rows}
        note={joinNotes(axisTruncationNote(d, 'taxesPaid.years', d.taxesPaid.years.length, 'лет'), truncationNote(d, TRUNCATION_KEYS.taxesPaid, d.taxesPaid.rows.length))}
        columns={[{ key: 'name', label: 'Налог' }, ...byAxis(d.taxesPaid.years)]}
      />
      <FocusDataTable
        caption="Задолженность по налогам и сборам, ₽"
        rows={d.taxDebts.rows}
        note={joinNotes(axisTruncationNote(d, 'taxDebts.periods', d.taxDebts.periods.length, 'периодов'), truncationNote(d, TRUNCATION_KEYS.taxDebts, d.taxDebts.rows.length))}
        columns={[{ key: 'name', label: 'Налог' }, ...byAxis(d.taxDebts.periods, formatPeriod)]}
      />
      <FocusDataTable
        caption="Налоговая нагрузка"
        rows={d.taxBurden.rows}
        note={joinNotes(axisTruncationNote(d, 'taxBurden.years', d.taxBurden.years.length, 'лет'), truncationNote(d, TRUNCATION_KEYS.taxBurden, d.taxBurden.rows.length))}
        columns={[{ key: 'name', label: 'Показатель' }, ...byAxis(d.taxBurden.years)]}
      />
    </>
  )
}

const CASE_COLUMNS = [
  { key: 'date', label: 'Дата', render: (r) => formatDay(r.date) },
  { key: 'number', label: 'Номер дела' },
  { key: 'category', label: 'Категория' },
  { key: 'amountRub', label: 'Сумма иска', num: true, render: (r) => (r.amountRub == null ? null : formatRubles(r.amountRub)) },
  { key: 'status', label: 'Статус' },
]

function Arbitration({ d }) {
  return (
    <>
      <FocusDataTable
        caption="Истец"
        rows={d.arbitration.plaintiff}
        note={truncationNote(d, TRUNCATION_KEYS.plaintiff, d.arbitration.plaintiff.length)}
        columns={CASE_COLUMNS}
      />
      <FocusDataTable
        caption="Ответчик"
        rows={d.arbitration.defendant}
        note={truncationNote(d, TRUNCATION_KEYS.defendant, d.arbitration.defendant.length)}
        columns={CASE_COLUMNS}
      />
    </>
  )
}

function Leasing({ d }) {
  return (
    <FocusDataTable
      caption="Договоры лизинга"
      rows={d.leasing}
      note={truncationNote(d, TRUNCATION_KEYS.leasing, d.leasing.length)}
      columns={[
        { key: 'number', label: 'Номер' },
        { key: 'lessor', label: 'Лизингодатель' },
        { key: 'subject', label: 'Предмет лизинга' },
        { key: 'startDate', label: 'Начало', render: (r) => formatDay(r.startDate) },
        { key: 'plannedEndDate', label: 'Плановое окончание', render: (r) => formatDay(r.plannedEndDate) },
        { key: 'status', label: 'Статус' },
        { key: 'endDate', label: 'Окончание', render: (r) => formatDay(r.endDate) },
        { key: 'endReason', label: 'Причина окончания' },
      ]}
    />
  )
}

function Licenses({ d }) {
  return (
    <FocusDataTable
      caption="Лицензии"
      rows={d.licenses}
      note={truncationNote(d, TRUNCATION_KEYS.licenses, d.licenses.length)}
      columns={[
        { key: 'number', label: 'Номер' },
        { key: 'activity', label: 'Вид деятельности' },
        { key: 'authority', label: 'Лицензирующий орган' },
        { key: 'source', label: 'Источник' },
        { key: 'registeredAt', label: 'Внесена', render: (r) => formatDay(r.registeredAt) },
        { key: 'startDate', label: 'Начало', render: (r) => formatDay(r.startDate) },
        { key: 'endDate', label: 'Окончание', render: (r) => formatDay(r.endDate) },
        { key: 'status', label: 'Статус' },
      ]}
    />
  )
}

function Sro({ d }) {
  return (
    <FocusDataTable
      caption="Саморегулируемые организации"
      rows={d.sro}
      note={truncationNote(d, TRUNCATION_KEYS.sro, d.sro.length)}
      columns={[
        { key: 'regNumber', label: 'Рег. номер' },
        { key: 'name', label: 'Наименование' },
        { key: 'memberStatus', label: 'Статус члена' },
        { key: 'sroStatus', label: 'Статус СРО' },
        { key: 'registeredAt', label: 'Вступление', render: (r) => formatDay(r.registeredAt) },
        { key: 'endedAt', label: 'Выход', render: (r) => formatDay(r.endedAt) },
        { key: 'responsibility', label: 'Уровень ответственности' },
      ]}
    />
  )
}

function Ekg({ d }) {
  const { ekg } = d
  const num = (v) => (v == null ? null : formatAmount(v))
  return (
    <Fields
      fields={[
        { label: 'Рейтинг', value: ekg.grade },
        { label: 'Статус', value: ekg.status },
        { label: 'Балл', value: num(ekg.score) },
        { label: 'Экология', value: num(ekg.ecology) },
        { label: 'Персонал', value: num(ekg.staff) },
        { label: 'Государство', value: num(ekg.state) },
      ]}
    />
  )
}

function Warnings({ d }) {
  const note = truncationNote(d, TRUNCATION_KEYS.warnings, d.warnings.length)
  return (
    <>
      <ul className="cpf-plain-list">{d.warnings.map((line, index) => <li key={index}>{line}</li>)}</ul>
      {note && <p className="cpf-note">{note}</p>}
    </>
  )
}

const BODY = {
  contacts: Contacts, people: People, codes: Codes, bank: Bank, staff: Staff, finance: Finance, taxes: Taxes, arbitration: Arbitration,
  leasing: Leasing, licenses: Licenses, sro: Sro, ekg: Ekg, warnings: Warnings,
}

/**
 * Раскрывающиеся разделы расширенных сведений (детальная выгрузка «карточка компании»). Разделы свёрнуты; без данных — не показываются; нет сведений
 * вообще — нет и группы. Тело раздела строится только у раскрытого: свёрнутый раздел таблиц не создаёт.
 * @param {{details: unknown, reportDate: string | null | undefined}} props details — report.details как пришёл; reportDate — дата отчёта.
 */
export default function FocusDetails({ details: raw, reportDate }) {
  const details = useMemo(() => normalizeDetails(raw), [raw])
  const sections = useMemo(() => detailSections(details), [details])
  if (!details || sections.length === 0) return null
  return (
    <section className="cpf-ext" aria-label="Расширенные сведения" data-focus-details>
      <h4 className="cpf-heading cpf-ext-heading">{detailsHeading(details, reportDate)}</h4>
      {sections.map(({ id, title, count }) => <Section key={id} id={id} title={title} count={count} details={details} />)}
    </section>
  )
}

function Section({ id, title, count, details }) {
  const [open, setOpen] = useState(false)
  const Body = BODY[id]
  return (
    <details className="cpf-card cpf-ext-section" data-section={id} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="cpf-ext-title">
          {title}
          {count != null && <span className="cpf-ext-count">{formatAmount(count)}</span>}
        </span>
        <IconChevronDown />
      </summary>
      <div className="cpf-details-body cpf-ext-body">{open && <Body d={details} />}</div>
    </details>
  )
}
