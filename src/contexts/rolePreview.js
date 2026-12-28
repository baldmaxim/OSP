// Просмотр интерфейса от имени роли: кто может его включить, когда он действует и что в нём хранится. Отдельно от RoleContext —
// чтобы правило проверялось без React: стенды подменяют контекст целиком.
import { ROLES } from './roleConstants.js'

export const mayPreviewRoles = ({ role, isSuperadmin }) => role === ROLES.ADMIN || isSuperadmin === true

// Режим действует, только если его включил тот, кому это разрешено: подложенный в sessionStorage ключ сам по себе прав не
// меняет (он их только сужает, но проверка всё равно нужна — иначе режим «залипнет» у обычного сотрудника, открывшего вкладку
// после админа).
export const isPreviewActive = (preview, account) => !!preview && mayPreviewRoles(account)

// Состояние просмотра. Список полей закрытый: не названное здесь в просмотр не попадает.
export function buildPreviewState(roleKey, permissions, options) {
  const contractor = roleKey === ROLES.CONTRACTOR
  return {
    role: roleKey,
    permissions,
    // Привязка к объектам: у руководителя строительства от неё зависит половина
    // интерфейса, поэтому её тоже можно смоделировать.
    objectIds: Array.isArray(options.objectIds) ? options.objectIds : [],
    // Для подрядчика нужна организация — под неё фильтруется весь кабинет.
    counterparty: options.counterparty || null,
    // Учётка организации (user_roles.user_id), от имени которой смотрит администратор: список кабинета применяет её правило (с
    // регистрации или обычная), итог завершённого тендера — bid_tender_result(p_tender, p_account). Пусто — просмотр по организации,
    // как раньше (первая учётка организации). Переживает F5 вместе со всем состоянием просмотра (sessionStorage).
    accountId: contractor && options.accountId ? String(options.accountId) : null,
    // Учётка с регистрации на сайте: по этому признаку боковая панель (учётку она не читает) не показывает раздел «Договоры».
    // Ключ есть только у такой учётки.
    ...(contractor && options.selfRegistered === true ? { selfRegistered: true } : {}),
    startedAt: new Date().toISOString(),
  }
}
