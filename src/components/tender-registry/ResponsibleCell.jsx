import { phoneHref } from '../../utils/siteContacts'

// Ячейка «Ответственный инженер»: ФИО целиком, без инициалов (решение владельца 28.12.2026), под ним телефон; телефон со
// ссылкой tel:, если из него получается номер для звонка. Нет имени — «—». Назначение ответственного — у реестра сотрудника,
// здесь только показ.
//
// name, phone — полное имя и телефон из базы;
// label       — подпись ячейки на телефоне (data-label); null — без подписи.
export default function ResponsibleCell({ name, phone, label = 'Ответственный инженер', className = '' }) {
  const href = phone ? phoneHref(phone) : null
  return (
    <td className={className || undefined} data-label={label ?? undefined}>
      {name ? <span>{name}</span> : <span className="tp-dash">—</span>}
      {phone && (
        <div className="tp-sub-line ui-num">
          {href ? <a href={href} className="link">{phone}</a> : phone}
        </div>
      )}
    </td>
  )
}
