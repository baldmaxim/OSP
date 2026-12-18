// Что окно контрагента (CounterpartyInfoModal, открывается из реестра договоров) вправе читать у роли.
//
// Окно — карточка контрагента только для чтения, и роль, у которой есть лишь «Договоры», открывает его так же, как «Контрагентов».
// Права тут не расширяются: окно показывает только то, что шлюз и так отдаёт роли, а остальное не запрашивает вовсе (иначе
// запрос закрытой таблицы вернул бы отказ и ошибку в консоли). Правила совпадают с server/osp-api/src/data/db-sections.json
// и s3Presign.js (READ_RULES); согласие проверяет tests/tender/counterparty-info-access.test.mjs по настоящим правилам шлюза.
//
//   canView — функция useRole().canView(раздел).
//
//   contacts     counterparty_contacts: «Контрагенты», «Тендеры», «Тендеры на материалы», «Заявки на ДС».
//   affiliates   counterparty_relations: только «Контрагенты».
//   manualLinks  counterparty_contract_links (ручные привязки договоров): только «Контрагенты».
//   documents    вкладка «Документы»: список s3_documents читает любой сотрудник, а ссылку на скачивание файла контрагента
//                osp-api выдаёт только при «Контрагентах» (READ_RULES.counterparties) — без права вкладки нет, а не «пустая».
//   contracts    дерево «объект → договоры → ДС»: «Договоры» (полные колонки договоров).
//   dcRequests   заявки на ДС в том же дереве: «Заявки на ДС».
//   openInCounterparties  кнопка «Открыть в «Контрагентах»»: маршрут закрыт тем же правом просмотра.
export function counterpartyInfoAccess(canView) {
  const counterparties = Boolean(canView('counterparties'))
  return {
    contacts: counterparties || Boolean(canView('tenders')) || Boolean(canView('tenders_materials')) || Boolean(canView('dc_requests')),
    affiliates: counterparties,
    manualLinks: counterparties,
    documents: counterparties,
    contracts: Boolean(canView('contracts')),
    dcRequests: Boolean(canView('dc_requests')),
    openInCounterparties: counterparties,
  }
}
