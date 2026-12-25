// Подвкладка «СРО»: членство в СРО с правами и взносами в компенсационные фонды, ЭКГ-рейтинг со ссылкой на первоисточник.
import { Fields, FocusCard, FocusRecords, dated } from './FocusFields'
import { TRUNCATION_KEYS, formatAmount, truncationNote } from './focusDetailsModel.js'

const sroFields = (s) => [
  { label: 'Рег. номер', value: s.regNumber },
  { label: 'Наименование', value: s.name },
  { label: 'Статус члена', value: s.memberStatus },
  { label: 'Статус СРО', value: s.sroStatus },
  { label: 'Вступление', value: dated(s.registeredAt) },
  { label: 'Выход', value: dated(s.endedAt) },
  { label: 'Уровень ответственности', value: s.responsibility },
  { label: 'Основание', value: s.basis, multiline: true },
  { label: 'Право в отношении объектов капитального строительства', value: s.rightCapital },
  { label: 'Право в отношении особо опасных, технически сложных и уникальных объектов', value: s.rightHazardous },
  { label: 'Право в отношении объектов использования атомной энергии', value: s.rightNuclear },
  { label: 'Обязательства', value: s.obligations, multiline: true },
  { label: 'Размер взноса в компенсационный фонд возмещения вреда', value: s.damageFund },
  { label: 'Размер взноса в компенсационный фонд обеспечения договорных обязательств', value: s.contractFund },
  { label: 'Примечание', value: s.note, multiline: true },
]

export default function FocusLicensesTab({ details }) {
  const { sro, ekg } = details
  const num = (value) => (value === null ? null : formatAmount(value))
  const hasEkg = Object.values(ekg).some((v) => v !== null)
  return (
    <>
      {sro.length > 0 && (
        <FocusCard title="СРО">
          <FocusRecords caption="Саморегулируемые организации" items={sro} fields={sroFields} note={truncationNote(details, TRUNCATION_KEYS.sro, sro.length)} />
        </FocusCard>
      )}
      {hasEkg && (
        <FocusCard title="ЭКГ-рейтинг">
          <Fields
            fields={[
              { label: 'Рейтинг', value: ekg.grade },
              { label: 'Статус', value: ekg.status },
              { label: 'Балл', value: num(ekg.score) },
              { label: 'Экология', value: num(ekg.ecology) },
              { label: 'Персонал', value: num(ekg.staff) },
              { label: 'Государство', value: num(ekg.state) },
              { label: 'Примечание', value: ekg.note, multiline: true },
              {
                label: 'Подробнее',
                value: ekg.sourceUrl && <a className="cpf-link" href={ekg.sourceUrl} target="_blank" rel="noopener noreferrer">Ссылка на первоисточник</a>,
              },
            ]}
          />
        </FocusCard>
      )}
    </>
  )
}
