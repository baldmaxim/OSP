# Карта прав по коду: таблица → разделы интерфейса (вход для Р2c)

> Собрано 2026-10-08 по `src/` (все `db.from` / `db.rpc`). Пути — от `src/`, номера строк на коммит
> `f9f2dd3`. Персональных данных нет. Принцип Р2: **сервер разрешает ровно то, что разрешает интерфейс**.
> Сокращения: S/I/U/D/Up — чтение/вставка/изменение/удаление/upsert; E(x) — `canEdit(x)`.

## Гейты маршрутов (`App.jsx`)

| Раздел | Страницы |
|---|---|
| objects | ObjectsPage, ObjectDetailPage |
| contacts | ContactsPage |
| counterparties | CounterpartiesPage |
| general_documents | GeneralDocumentsPage |
| tasks | TasksPage |
| tenders | tenders-hub (src/pages/tenders-hub), TendersPage (стройка/гарантия/совместные/прочие), TenderDetailPage, CostPlansPage, KpReviewPage, SummaryPage |
| tenders **или** tenders_materials | TendersPage — тендеры на материалы |
| tenders **или** vors | VorsPage |
| analysis_kp | окно «Анализ ВОР/КП» в «Проверке КП» — KpAnalysisDialog (к базе не обращается) |
| contracts | ContractsPage, PsdcBatchPage, ContractDetailPage |
| dc_requests | DcRequestsPage |
| doc_check_requests | DocCheckRequestsPage |
| rates_registry | RatesRegistryPage |
| reports | ReportsPage |
| admin | AdminPage (+ `isAdmin || isSuperAdmin`) |
| любой одобренный сотрудник | уведомления, `/general`, профиль |

Недоступные из интерфейса страницы (не импортируются): DocumentCheckPage, AcceptancePage, BSMContractRatesPage,
BSMContractorRatesPage, BSMRatesPage, BSMComparisonPage, BSMSelectionPage, ContractRegistry, GeneralInfo.
Значит, у `bsm_*`, `document_check_requests`, `document_check_request_history` **живого доступа из
интерфейса нет**.

## Таблица → кто читает, кто пишет, чем ограничено в интерфейсе

### Объекты
| Таблица | Пишут | Гейт записи | Читают ещё |
|---|---|---|---|
| objects | ObjectsPage (I/U/D, импорт Excel, **удаление — не только админ**), ObjectDetailPage | E(objects) | почти все разделы (справочники), витрина (anon), кабинет подрядчика |
| object_staff, object_documents, object_estimate_items, object_warranties, object_warranty_retentions, object_warranty_retention_payments, object_areas | ObjectDetailPage | E(objects); смета — ещё «смета не утверждена» | экспорт объектов |
| object_contract_attachments | ContractsPage | **E(contracts)** | ContractDetailPage |
| storage `object-photos` | ObjectsPage | E(objects) | — |

### Справочники
| Таблица | Пишут | Гейт записи | Читают ещё |
|---|---|---|---|
| contacts, positions, departments | ContactsPage | E(contacts) | objects, tenders, contracts, dc_requests, vors |
| counterparties | CounterpartiesPage; **окончательное удаление — isAdmin** | E(counterparties) | contracts, tenders, dc_requests, admin, кабинет (своя) |
| counterparty_contacts, counterparty_relations, work_types, counterparty_audit_log | CounterpartiesPage | E(counterparties) | tenders (контакты) |
| general_documents, general_document_links, general_document_folders | GeneralDocumentsPage | E(general_documents) | — |

### Задачи
| Таблица | Пишут | Гейт записи |
|---|---|---|
| tasks | TasksPage, TaskDetailModal, services/tasks.js | создать — E(tasks); править/удалить — E(tasks) **или автор**; статус — ещё **исполнитель** |
| task_participants, task_checklist_items | то же | E(tasks) или автор; отметка пункта — ещё исполнитель |
| task_comments | TaskDetailModal | **нет гейта**: любой, кто видит задачу |
| task_audit_log | services/tasks.js | пишется при каждой правке |
| employee_directory (вью) | — (только чтение) | — |

### Тендеры
| Таблица | Пишут | Гейт записи |
|---|---|---|
| tenders | TendersPage (статус, ответственные, ссылки, папка, РД, письмо, `materials_*`, форма, вставка, победитель) | `canEditTenders` = E(tenders) **или** (вид «материалы» **и** E(tenders_materials)) |
| tenders `tg_published*` | TendersPage | то же **или роль economist** |
| tenders — мягкое и окончательное удаление | TendersPage | **isAdmin** |
| tenders `work_description` (синхронизация детей на чтении) | TendersPage | **нет гейта**: любой зритель списка материалов |
| tenders `cost_plan_*` | CostPlansPage | **нет гейта**: любой с правом видеть тендеры |
| tenders `vor_*` | VorsPage | E(tenders) **или** E(vors) |
| tender_counterparties | TendersPage, TenderDetailPage, кабинет (свои строки, только статус) | canEditTenders / E(tenders) |
| tender_counterparty_proposals | TenderDetailPage, TenderProposalUploadModal, TenderProposalsCompare; кабинет (свои) | E(tenders) |
| tender_proposal_files | TenderCounterpartyFiles и др. | вставка/удаление — canEditTenders; **проверка КП — роль** admin/суперадмин/economist; замечания — admin/суперадмин/engineer; стадия — **суперадмин** |
| tender_estimate_items, tender_winners, tender_docs, tender_doc_links | TenderDetailPage, TendersPage | E(tenders) / canEditTenders |
| tender_vor_supply_rates, tender_supply_sources, tender_supply_links (20261022), tender_supply_comments (20270105) | TenderDetailPage (импорт Excel), SupplyPricingPanel (цены, позиции, ссылки на документы, комментарии) | **в базе (20261020):** E(tenders) **или** E(tenders_materials); тендер на материалы «Завершён» — триггер отказывает всем |
| tender_supply_import_state (20261024) | TendersPage (статус расценки в реестре материалов), SupplyPricingPanel (причины отказов файлов) | читает сотрудник; пишет только служба osp-api (supplyImport, osp:internal) |
| supply_autofill, supply_suggestion_counts, supply_rate_suggestions, supply_rate_origins (20261023; подбор похожих и файл документа — 20261025) | SupplyPricingPanel, SupplySuggestMenu (цены из других тендеров) | функции с правами вызывающего: читают и пишут через правила по строкам цен; подстановка — только при `supply_can_edit()` и незакрытом тендере |
| s3_documents `doc_category='supply_doc'` (20261025) | SupplyPricingPanel, SupplyLinkDialog, SupplyDocImportDialog (файл счёта / КП поставщика к позициям) | загрузка — `owner_type='tender'`, основной тендер (право раздела тендеров, WRITE_RULES); читает сотрудник, подрядчику категория закрыта; документ позиции — `tender_supply_links.s3_document_id`, права ссылок |
| tender_supply_rate_log | только триггер на tender_vor_supply_rates | записи пользователя нет; читает сотрудник |
| tender_rd_codes, tender_rd_document_codes | TenderRdCodesTab, TenderVorRdPanel | E(tenders); в «ВОРах и РД» — E(tenders) **или** E(vors) |
| tender_audit_log | TendersPage, TenderDetailPage, CostPlansPage, VorsPage | пишется при правках |
| vor_requests | VorsPage, VorRequestModal | E(tenders) **или** E(vors); читает ещё reports |

### Договоры
| Таблица | Пишут | Гейт записи |
|---|---|---|
| contracts | ContractsPage, ContractDetailPage, ContractsImportModal | E(contracts); **окончательное удаление — isAdmin** |
| contract_counterparties, contract_appendices, contract_advance_schedule | ContractsPage, ContractDetailPage | E(contracts) |
| contract_number_counters (20270110) | — (ContractsPage, ContractNumberingModal только читают) | читает сотрудник; пишет только триггер договоров `contracts_number_counter`; номер по схеме у договоров не повторяется (`contracts_scheme_number_uniq`) |
| contracts.contract_number, number_source, contract_kind (20270431) | ContractsPage, ContractsImportModal, триггер доски заявок | E(contracts), **и в базе** (триггеры `contracts_number_access` — без права правки реестра отказ до поиска повтора — и `contracts_number_assign`): номер присваивает база по виду договора; свой номер новому договору и правка присвоенного — только `is_admin()`; импорт (`number_source = 'import'`) — с номером из файла; повтор полного номера — отказ. Вид договора меняет тот же, кто правит строку реестра |
| objects.contract_code (20270110) | ContractNumberingModal | **в базе:** меняет только `is_admin()` (триггер `objects_contract_code_guard`) |
| contract_attachments | — (только чтение) | — |
| contract_audit_log | ContractsPage, ContractDetailPage | пишется при правках |
| contract_clause_disputes | ContractClausesTab | сотрудник — E(contracts); подрядчик — свои, только `counterparty_text` |
| contract_clause_comments | ContractClausesTab | **нет гейта**: любой зритель договора и подрядчик |
| contract_clauses | — (кабинет читает) | — |
| psdc* | только RPC `psdc_*` (права — на сервере, `psdc_contracts_permission`) | E(contracts) |

### Заявки, реестр, настройки, администрирование
| Таблица | Пишут | Гейт записи |
|---|---|---|
| dc_requests, dc_request_tasks, dc_request_audit_log | DcRequestsPage | E(dc_requests); выход из «проверки по договору» — admin/суперадмин/lawyer; **окончательное удаление — isAdmin только в интерфейсе** |
| dc_request_comments (20270424) | DcRequestWindow → «Обсуждение» | **в базе:** читает и пишет `osp_can('dc_requests', 'view')`, с привязкой к объектам — по заявкам своих объектов (`dc_request_scope()`); автор, время и снимок файлов — триггер; правки и удаления нет (ни правила, ни выдачи). Служебный ключ API «Заявки на ДС» читает и пишет (решение владельца 29.12.2026), подпись — «API: …» |
| dc_request_comments.is_note, строки о примечании в dc_request_audit_log (20270427) | DcRequestWindow → «Обсуждение», «История» | **в базе:** сообщение «Примечание» ведёт только база по `dc_requests.notes` (триггеры); добавить, изменить, удалить не может никто из клиентов, служебный ключ тоже. Его и строки истории `field_name = 'notes'` не получают сотрудники с привязкой к объектам (`dc_request_scope()`); запись истории — прежняя. Колонка `dc_requests.notes` читается прямым запросом, как раньше |
| dc_request_talk_reads (20270424) | DcRequestsPage: «прочитано» | вошедшим не выдана: своя строка через `dc_request_talk_state` и `dc_request_talk_mark` (V(dc_requests), заявка в охвате); ключу API — отказ |
| dp_requests (20261227, 20261231) | DpRequestsPage | **в базе:** читает V(dp_requests) в пределах своих объектов (`dp_request_scope`), заявку без объекта — E(dp_requests) и автор, черновик — только автор; создаёт E(dp_requests_create), с объектом — только своим; правит E(dp_requests), автор с E(dp_requests_create) — в своей заявке, пока статус «Новая», только примечание (объект, договор, сумму и ответственного держит триггер, `dp_work_fields`); статус — E(dp_requests); насовсем удаляется только свой черновик; подача без файла понятийного соглашения — отказ триггера |
| dp_request_alert_recipients (20261227) | DpRecipientsModal | **в базе:** читает сам получатель и E(admin); добавляет и убирает E(admin); UPDATE не выдан |
| dp_request_alerts (20261227) | DpRequestAlert | вошедшим не выдана: заводит триггер при подаче заявки, читает и гасит только сам получатель через `dp_request_my_alerts` и `dp_request_alerts_ack` |
| doc_check_assign_alerts (20270225, поводы — 20270426) | DpRequestAlert | вошедшим не выдана: заводит триггер доски (исполнитель, ответственный за ПСДЦ, инженер тендера «Заключения ДП»); читает и гасит только своё — `doc_check_assign_my_alerts` и `doc_check_assign_alerts_ack`. Функция чтения сама требует V(doc_check_requests) и объект в `doc_check_scope()` |
| doc_check_requests, doc_check_request_audit_log | DocCheckRequestsPage | E(doc_check_requests); создание — ещё E(doc_check_requests_create), только в «Новые заявки». **В базе (20270101):** любой сотрудник, с привязкой к объектам — только заявки своих объектов (`doc_check_scope()`; без объекта — не видна), и чтение, и запись; **запись заявок (20270102, триггер `doc_check_requests_write_guard`):** менять и удалять — E(doc_check_requests), вставка — E или E(doc_check_requests_create) со статусом `new`, не в архиве и не удалённая (исполнителей, срок, приоритет, цвет и метки автора триггер снимает). История — как в 20270101 |
| doc_check_request_comments (20261124) | DocCheckDetailModal → «Обсуждение» | **в базе:** читает и пишет `osp_can('doc_check_requests', 'view')`, с привязкой к объектам — по заявкам своих объектов (20270101); автор и время — триггер; правки и удаления нет (ни правила, ни выдачи) |
| doc_check_request_steps (20261124) | DocCheckDetailModal → «Шаги» | **в базе:** читает V(doc_check_requests); добавляет, удаляет E(doc_check_requests); меняет E или исполнитель заявки (`assignee_ids`) — ему триггер оставляет только отметку `is_done`; с привязкой к объектам — всё по заявкам своих объектов (20270101) |
| kp_/supply_rates_registry и фильтры | — (чтение) | раздел rates_registry; `refresh_rates_registry` — **любой зритель реестра** |
| supply_registry_imports, supply_registry_rates, supply_registry_import() (20270224) | RatesRegistryPage → «Расценки от снабжения СУ-10» → «Загрузить из Excel» (SupplyRegistryImportDialog), «Удалить» загрузку в том же окне | **в базе:** загрузка и удаление загрузки — E(rates_registry) = `osp_can('rates_registry', 'edit')`; читает читатель реестра (`osp_registry_reader`); строки напрямую не пишутся и не правятся (только функцией, удаляются с загрузкой); в реестре — сразу (представление supply_rates_registry). **20270227 (база Яндекса):** строки — в `osp_private.supply_registry_rates` (без правил, шлюз её не видит: `supply_registry_rates none`), читаются только представлениями реестра (`osp_registry_reader`); подробности строки и ссылка на счёт — колонками того же представления |
| kp_manual_rates (20261122) | RatesRegistryPage → «Добавить расценку» (KpManualRateDialog), «Проверить по файлу» → «Добавить в реестр» (KpRateCheckDialog), изменить / удалить в колонке «Документ (ВОР)» | **в базе:** E(rates_registry) = `osp_can('rates_registry', 'edit')`; читает читатель реестра (`osp_registry_reader`); кто и когда — триггер; в реестре — сразу (представление kp_rates_registry) |
| kp_rates_lookup (20261122) | KpRateCheckDialog (похожие расценки для строк файла) | функция с правами вызывающего: строки — представление реестра (читатель реестра); проверять по файлу может любой зритель реестра |
| app_settings | TendersPage (дежурный — **isAdmin**), RootFolderPathButton (canEditTenders / E(tenders) / E(contracts)), DcRequestsPage (E(dc_requests)) | по ключу |
| user_roles | вход (своя строка), профиль (свои 3 поля), AdminPage | см. ниже |
| roles, role_permissions | AdminPage | admin; читают все (роли — даже аноним, с запасным вариантом) |

### `s3_documents` по `owner_type`
| owner_type | Гейт загрузки и удаления |
|---|---|
| tender | E(tenders) / E(tenders\|vors); **пакет тендера (VorDocsModal) — без гейта**: любой сотрудник на странице |
| contract | E(contracts); **список файлов в карточке договора — без гейта**: любой зритель договоров |
| object | E(objects) |
| object, `doc_category` `cost_plan_direct_costs` / `cost_plan_kp_before_transfers` (документы «Расчёта ПЗ» объекта, 20261121) | **E(cost_plan_docs)** — администратор и экономист ОСП, 20261130 (osp-api `CATEGORY_RULES`: при ссылке на загрузку, подтверждении и удалении — вместо E(objects)); журнал `cost_plan_calc_file_log` — читает сотрудник, пишет только триггер |
| counterparty | E(counterparties) |
| dc_request | E(dc_requests); файл обсуждения (`dc_request_chat`, 20270424) — V(dc_requests) и заявка своего объекта: прикладывает и убирает свой неотправленный; отправленный не меняет и не удаляет никто, служебный ключ тоже (`s3_documents_dc_chat_guard`); перенести его между «Из обсуждения» и разделами (20270428) — E(dc_requests) и заявка своего объекта, удалить нельзя и в разделе (`s3_documents_request_posted_keep`) |
| dp_request | E(dp_requests) или E(dp_requests_create) в osp-api; **какую заявку можно менять, решает триггер базы** `s3_documents_dp_request_guard`: E(dp_requests) — любую, автор — свою, пока статус «Новая» |
| doc_check_request | E(doc_check_requests) или E(doc_check_requests_create) в osp-api; **какую заявку можно, решает триггер базы** `s3_documents_doc_check_guard` (20270102): E(doc_check_requests) — любую, автор с правом создания — свою, пока она в «Новых заявках»; те же — перенос файла между разделами и «Из обсуждения» (20270428); отправленный в переписке файл не удаляет никто |
| general_document | E(general_documents) |
| task | **любой зритель задачи** |
| general (заявки на ВОР, ПСДЦ) | E(tenders\|vors); ПСДЦ — contracts |
| general (шаблон раздела, `section_templates`, 20261107) | **isAdmin** (osp-api: `osp_can('admin', …)`); строки шаблонов читает сотрудник, писать некому |
| general (расценка реестра КП, добавленная вручную, `kp_manual_rates`, `doc_category='kp_manual_rate'`, 20261122) | E(rates_registry) |

Переименование файла (окно просмотра, только `file_name`, расширение прежнее): право — как у удаления, по той же таблице;
osp-api, действие `rename`. Кнопку показывает страница, которая передала `onRenamed` (подрядчику — нет).

## Кабинет подрядчика (организация — `user_roles.counterparty_id`)
- **Читает:** свою строку `user_roles`, `roles`, `contract_clauses`, `tender_estimate_items` приглашённого тендера,
  `s3_documents` тендера (пакет, РД, ВОР) и договора, свои `tender_counterparty_proposals`, свои
  `contract_clause_disputes` и комментарии к ним. Тендеры, договоры и название организации — функциями
  `bid_contractor_tenders`, `contractor_contracts`, `contractor_org_name` (20261201): только перечисленные поля.
- **Пишет:** свои предложения (удалить и вставить, пока идёт приём), отметку участия функцией
  `contractor_set_participation` (`proposal_provided` / `declined`, пока идёт приём), разногласия (вставка, только
  `counterparty_text`), комментарии, свою строку `user_roles` при первом входе.
- **Опирается только на подрядческие политики** — широкие ему не нужны.
- `s3-presign` отдаёт подрядчику файлы договоров и пакет, РД и ВОР тендера, если строку показало правило `s3_documents`.

## Витрина (`PublicTendersPage`, аноним)
`tenders`: id, public_tender_number, work_description, даты, status, tender_package_link, tender_type,
deleted_at, `objects(name, address, map_link, status)`. Фильтры `deleted_at`, `tender_type`, статус объекта —
**только на клиенте**: функция витрины (Р2e) должна делать их на сервере.

## Вход и роль
- Своя строка `user_roles` — до проверки одобрения; саморегистрация: `engineer` или `contractor`, не одобрен.
- Суперадмин (адрес в коде) сам себе ставит `admin` и одобрение.
- Одобренный сотрудник читает `role_permissions` своей роли.
- `touch_last_login` после входа.
- **Профиль:** свои `full_name` / `work_phone` / `work_email` — сейчас не сохраняется у не-админа (Р2h).

## Что пишут в «чужие» таблицы (учесть в Р2c)
- **vors** (без tenders) → `tenders.vor_*`, `tender_audit_log`, файлы тендера (РД, ВОР), `tender_rd_codes`,
  `tender_rd_document_codes`, `vor_requests`.
- **tenders_materials** (без tenders) → `tenders` (материалы), участники, победители, файлы КП,
  `app_settings` (`tenders_root_folder_path:materials`).
- **Зритель тендеров** → `tenders.cost_plan_*`; зритель списка материалов → синхронизация
  `work_description`.
- **Роль economist / engineer** → `tg_published*`, проверка КП и замечания.
- **contracts** → `object_contract_attachments`, суммы через ПСДЦ; зритель договоров → файлы договора,
  комментарии, ИИ.
- **objects** → `object_staff`.
- **counterparties** → каскад `work_type`; **contacts** → каскад `position`.
- **Зритель задачи** → комментарии, файлы; исполнитель → статус и отметки.
