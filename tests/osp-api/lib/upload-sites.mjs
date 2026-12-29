// Все места загрузки файлов в интерфейсе (src/): тип владельца и таблица, из которой берётся owner_id.
// Рецензия 2: файлы вкладки «Документы» тендера шли с типом tender, но с id строки tender_docs, а сервер
// искал владельца только в tenders. Таблица сверена с кодом по каждому вызову. Сканер
// (tests/osp-api/upload-sites.test.mjs) роняет тест, если место загрузки появилось или поменяло тип
// владельца, а здесь — нет; server.test.mjs загружает по каждой паре «тип → таблица».

// Прямые вызовы uploadFile({ …, ownerType: '…' }). У файла с вызовами разных типов — запись на каждый тип.
export const UPLOAD_SITES = [
  { file: 'src/components/TenderDocumentsTab.jsx', calls: 1, owner: 'tender', table: 'tender_docs' }, // id из вставки tender_docs
  { file: 'src/components/TenderFinalDocBlock.jsx', calls: 1, owner: 'tender', table: 'tender_docs' }, // ensureTenderFinalDoc → tender_docs
  { file: 'src/services/tenderConceptAgreement.js', calls: 1, owner: 'tender', table: 'tender_docs' }, // шаблон и подписанное понятийное соглашение (20261210)
  { file: 'src/services/tenderProposalFiles.js', calls: 2, owner: 'tender', table: 'tenders' }, // КП и файл замечаний
  { file: 'src/services/tenderVorRd.js', calls: 1, owner: 'tender', table: 'tenders' },
  { file: 'src/services/supplyPricing.js', calls: 1, owner: 'tender', table: 'tenders' }, // счёт / КП поставщика к позициям расценки (основной тендер)
  { file: 'src/services/workPricing.js', calls: 1, owner: 'tender', table: 'tenders' }, // документ к работе ВОР (категория work_doc, 20270315; право — правка «Тендеров»)
  { file: 'src/services/psdc.js', calls: 1, owner: 'general', table: 'psdc' },
  { file: 'src/services/sectionTemplates.js', calls: 1, owner: 'general', table: 'section_templates' }, // шаблон раздела (миграция 20261107)
  // «Расчёт ПЗ» планов затрат: инструкции (якорь section_templates, 20261116), затем документы объекта по расчёту
  // (право cost_plan_docs — osp-api CATEGORY_RULES). Записи одного файла — в порядке вызовов в нём.
  { file: 'src/services/costPlanCalc.js', calls: 1, owner: 'general', table: 'section_templates' },
  { file: 'src/services/costPlanCalc.js', calls: 1, owner: 'object', table: 'objects' },
  // Документ расценки реестра КП, добавленной вручную (20261122): у первой строки, если файл один на несколько.
  { file: 'src/services/kpManualRates.js', calls: 1, owner: 'general', table: 'kp_manual_rates' },
  // Книга загрузки «Обмена справочников» (20270316, вкладка в «Администрировании»): владелец — строка журнала ref_exchange_imports,
  // категория ref_exchange обязательна, файл видит и меняет только администратор (s3Presign.js: WRITE_RULES / CHANGE_RULES / READ_RULES).
  { file: 'src/services/refExchange.js', calls: 1, owner: 'general', table: 'ref_exchange_imports', category: 'ref_exchange' },
  { file: 'src/pages/GeneralDocumentsPage.jsx', calls: 1, owner: 'general_document', table: 'general_documents' },
  { file: 'src/pages/ObjectDetailPage.jsx', calls: 1, owner: 'object', table: 'objects' },
  { file: 'src/components/ObjectDocumentFileSlot.jsx', calls: 1, owner: 'object', table: 'objects' },
  { file: 'src/services/objectDocMd.js', calls: 1, owner: 'object', table: 'objects' }, // файл .md документа объекта (20261202)
  { file: 'src/components/WarrantyActSignModal.jsx', calls: 1, owner: 'object', table: 'objects' },
  // Исходные файлы сметы КП / ПЗ во вкладке «Смета» (20270215; право kp_estimate — osp-api CATEGORY_RULES).
  { file: 'src/services/kpEstimate.js', calls: 1, owner: 'object', table: 'objects' },
  // Вкладка «ГПР» карточки объекта (20270313; миграция migration/yandex/20270313_object_gpr.sql). Записи одного файла — в порядке вызовов
  // в нём: документ карточки (ДГП, приложение, ДС — тот же путь, что у вкладки «Документы», правка «Объектов») и листы графика
  // (категория gpr_sheet — особого правила нет, действует правило объекта); затем файл-основание договора подряда (право просмотра «Договоров»).
  { file: 'src/services/gprEdit.js', calls: 2, owner: 'object', table: 'objects' },
  { file: 'src/services/gprEdit.js', calls: 1, owner: 'contract', table: 'contracts' },
  { file: 'src/components/CounterpartyCardChip.jsx', calls: 1, owner: 'counterparty', table: 'counterparties' },
  { file: 'src/pages/DcRequestsPage.jsx', calls: 1, owner: 'dc_request', table: 'dc_requests' },
  // Файл сообщения в обсуждении заявки на ДС (20270424): категория dc_request_chat — правом просмотра раздела (CATEGORY_RULES).
  { file: 'src/services/dcRequestTalk.js', calls: 1, owner: 'dc_request', table: 'dc_requests' },
  // Файлы новой заявки на проверку ДП/ДС от того, у кого право только создавать (20270102), и новой заявки на заключение ДП
  // (19.11.2026, кнопка в «Реестре по договорам»): id из вставки doc_check_requests — общий сервис доски.
  { file: 'src/services/docCheckRequests.js', calls: 1, owner: 'doc_check_request', table: 'doc_check_requests' },
  // Окно заявки на проверку ДП/ДС, раздел «Документы» (11.11.2026): понятийное соглашение и загружаемые документы.
  { file: 'src/components/doccheck/DocCheckFiles.jsx', calls: 1, owner: 'doc_check_request', table: 'doc_check_requests' },
  // Файл сообщения в обсуждении заявки (20270216): категория doc_check_chat — правом просмотра раздела (CATEGORY_RULES).
  { file: 'src/services/docCheckCard.js', calls: 1, owner: 'doc_check_request', table: 'doc_check_requests' },
  { file: 'src/components/ConceptAgreementCell.jsx', calls: 1, owner: 'contract', table: 'contracts' },
  { file: 'src/components/ContractClausesTab.jsx', calls: 1, owner: 'contract', table: 'contracts' },
]

// Компонент S3DocumentList грузит сам (uploadFile с его ownerType / ownerId) — места его использования.
export const LIST_SITES = [
  { file: 'src/components/TenderVorRdPanel.jsx', count: 2, owner: 'tender', table: 'tenders' },
  { file: 'src/components/VorDocsModal.jsx', count: 1, owner: 'tender', table: 'tenders' },
  { file: 'src/pages/ContractDetailPage.jsx', count: 1, owner: 'contract', table: 'contracts' },
  { file: 'src/pages/CounterpartiesPage.jsx', count: 2, owner: 'counterparty', table: 'counterparties' },
  // Окно контрагента реестра договоров, вкладка «Документы»: два списка (СБ и должная осмотрительность), только чтение
  // (canEdit={false}, canDelete={false}) — загрузки из окна нет; ownerId — id контрагента из counterparties.
  { file: 'src/components/counterparty/CounterpartyInfoModal.jsx', count: 2, owner: 'counterparty', table: 'counterparties' },
  { file: 'src/components/VorRequestModal.jsx', count: 2, owner: 'general', table: 'vor_requests' }, // REQUEST_OWNER_TYPE
  { file: 'src/components/tasks/TaskDetailModal.jsx', count: 1, owner: 'task', table: 'tasks' },
]

// Сам S3DocumentList: uploadFile с типом из props.
export const GENERIC_UPLOADERS = ['src/components/S3DocumentList.jsx']

// Различные пары «тип владельца → таблица»; category — если сервер требует её от файлов этого владельца (иначе загрузка — 400).
export const UPLOAD_PAIRS = [...new Map(
  [...UPLOAD_SITES, ...LIST_SITES].map(({ owner, table, category }) => [`${owner}:${table}`, { owner, table, ...(category ? { category } : {}) }]),
).values()]
