import { Fragment, useMemo } from 'react'
import { useRole } from '../contexts/RoleContext'
import { allowedTenderDepts } from '../utils/tenderDeptSelection'
import AccessDenied from './AccessDenied'

// Права по направлениям тендеров (17.12.2026, «Права доступа» → «Тендеры: ОС / ГО / совместные / прочее»): страница тендеров
// открывается ролям, которым открыто нужное направление, и получает список разрешённых направлений (children(allowed)).
// `need` — направление, без которого страница бессмысленна (например, «Планы затрат» ведутся только по ОС); без него — любое
// из четырёх. Нет подходящего — сообщение вместо страницы: ни одного запроса данных страница не делает. Набор направлений
// роли изменился (просмотр от имени роли) — страница собирается заново (key), с состоянием по новым правам.
export default function TenderDeptsGate({ need = null, deniedTitle, deniedMessage, children }) {
  const { canView } = useRole()
  const allowed = allowedTenderDepts(canView)
  const allowedKey = allowed.join(',')
  const stable = useMemo(() => allowed, [allowedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  if (need ? !stable.includes(need) : stable.length === 0) {
    return (
      <AccessDenied
        title={deniedTitle || 'Нет доступа к тендерам'}
        message={deniedMessage || 'Вашей роли не открыто ни одно направление тендеров. Обратитесь к администратору: направления отмечаются в «Администрирование» → «Права доступа».'}
        backTo="/"
      />
    )
  }
  return <Fragment key={allowedKey}>{children(stable)}</Fragment>
}
