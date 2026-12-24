// Что окно контрагента (CounterpartyInfoModal, открывается из реестра договоров) вправе читать у роли.
//
// Окно — карточка контрагента только для чтения, и роль, у которой есть лишь «Договоры», открывает его так же, как «Контрагентов».
// Права тут не расширяются: окно показывает только то, что шлюз и база и так отдают роли, а остальное не запрашивает вовсе (иначе
// запрос закрытой таблицы вернул бы отказ и ошибку в консоли). Правила совпадают с server/osp-api/src/data/db-sections.json
// и s3Presign.js (READ_RULES); согласие проверяет tests/tender/counterparty-info-modal.test.mjs («права окна совпадают с правилами
// шлюза») по настоящим правилам шлюза, а правило базы по файлам контрагента — по тексту migration/yandex/20270120_object_scope_files.sql.
//
//   canView — функция useRole().canView(раздел).
//
//   contacts     counterparty_contacts: «Контрагенты», «Тендеры», «Тендеры на материалы», «Заявки на ДС».
//   affiliates   counterparty_relations: только «Контрагенты».
//   manualLinks  counterparty_contract_links (ручные привязки договоров): только «Контрагенты».
//   documents    вкладка «Документы» и значки СБ и ДО в шапке: шлюз пускает к s3_documents любого сотрудника, но строки файлов
//                контрагента база отдаёт только при «Контрагентах» (правило s3_documents в 20270120_object_scope_files.sql), а ссылку
//                на скачивание osp-api выдаёт при нём же (READ_RULES.counterparties) — без права вкладки и значков нет вовсе:
//                пустая сводка показала бы ложное «нет документа».
//   contracts    дерево «объект → договоры → ДС»: «Договоры» (полные колонки договоров).
//   dcRequests   заявки на ДС в том же дереве: «Заявки на ДС».
//   focus        вкладка «Контур.Фокус» (только чтение): отчёт сервер отдаёт по праву просмотра «Контрагентов» — без него вкладки нет
//                и отчёт не запрашивается.
//   openInCounterparties  кнопка «Открыть в «Контрагентах»»: маршрут закрыт тем же правом просмотра.
export function counterpartyInfoAccess(canView) {
  const counterparties = Boolean(canView('counterparties'))
  return {
    contacts: counterparties || Boolean(canView('tenders')) || Boolean(canView('tenders_materials')) || Boolean(canView('dc_requests')),
    affiliates: counterparties,
    manualLinks: counterparties,
    documents: counterparties,
    focus: counterparties,
    contracts: Boolean(canView('contracts')),
    dcRequests: Boolean(canView('dc_requests')),
    openInCounterparties: counterparties,
  }
}
