// Кто видит раздел «Договоры» кабинета подрядчика. Бета: только администратор в просмотре «как подрядчик», и не у учётки с
// регистрации на сайте (ей договоры не отдаёт и функция базы contractor_contracts).

export const CONTRACTS_BETA = true // false — раздела нет ни у кого: ни пункта меню, ни маршрута, ни запросов

export const contractsVisible = ({ previewActive, selfRegistered }, enabled = CONTRACTS_BETA) =>
  enabled && previewActive === true && selfRegistered !== true
