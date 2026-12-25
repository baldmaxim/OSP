# API «Тендеры» ОСП — справочник для ИИ-агента, который пишет бота

Документ самодостаточен: по нему можно написать клиент без доступа к коду портала. Идентификаторы (таблицы, колонки,
значения) — точные; русские строки статусов — точные, включая «е/ё». Сверено с кодом портала 23.12.2026 (миграции до
`20270405`).

## 1. Модель доступа — прочитать до кода

- Бот работает с **тем же сервером, что и веб-раздел «Тендеры»** портала ОСП (`https://tender.su10.ru`): данные — через шлюз
  PostgREST `/api/db/*`, файлы — через `/api/tenders-api/v1/files`.
- Авторизация — **один служебный ключ** в заголовке `X-API-Key`. Ключ выдаёт администратор портала. Ключ **не принадлежит
  пользователю**: в базе нет «вошедшего», поэтому:
  - правила базы по строкам не действуют — бот видит **все** строки разрешённых таблиц, в том числе помеченные удалёнными
    (`deleted_at is not null`); фильтруйте сами;
  - **запреты базы, рассчитанные на пользователя, не срабатывают** — бизнес-правила из раздела 6 обязан соблюдать бот;
  - автор в истории не проставляется сервером — бот пишет его сам (раздел 6.1);
  - функции базы, которым нужен пользователь, отвечают `42501` или молча не делают ничего (раздел 5.3).
- Доступ ограничен **разделами «Тендеры», «Тендеры на материалы», «ВОРы и РД»** и чтением нужных им справочников: всё
  прочее (договоры, задачи, заявки, пользователи) — `403`.
- Ключ — секрет уровня администратора. Не логируйте его, не кладите в адрес запроса, храните в секрет-хранилище.

## 2. Подключение

| Что | Значение |
|---|---|
| Базовый адрес | `https://tender.su10.ru` |
| Заголовок | `X-API-Key: <ключ>` (ключ в `?key=` не принимается; вместе с `Authorization` — `400`) |
| Проверка ключа | `GET /api/tenders-api/v1/me` → `200 {"key":{"name","prefix","expiresOn"},"sections":["tenders","tenders_materials","vors"],"data":"…","files":"/api/tenders-api/v1/files"}` |
| Пределы | 600 запросов в минуту и 8 одновременно на ключ; неверный ключ — не больше 60 попыток в минуту с адреса |
| Тайм-аут запроса в базе | 120 с |
| Кодировка | JSON UTF-8; даты — `YYYY-MM-DD`; время — ISO 8601 с поясом; id — UUID |

**Повторы.** Сам по себе любой метод повторяется только после отказа, выданного до обращения к базе: `429`,
`503 OSP_UNAVAILABLE`, `503 OSP_READONLY` — после `Retry-After` (секунды; нет заголовка — 5–60 с с ростом). Остальные `5xx`
(в том числе `503 PGRST000`), обрыв соединения и тайм-аут клиента повторяются только на `GET` (с экспоненциальной паузой):
на записи они не говорят, выполнена она или нет, — сначала проверьте чтением (раздел 6.6). Повторный `POST` вслепую
создаст второй тендер. `401` / `403` по ключу — не повторять: ключ отозван, истёк или не того вида.

### 2.1. Ошибки

Шлюз `/api/db/*` отвечает в формате PostgREST: `{"code": "...", "message": "...", "details": null, "hint": null}`.
Маршруты файлов и `me` — `{"error": "текст", "code": "OSP_..."}`.

| HTTP | code | Смысл | Что делать |
|---|---|---|---|
| 400 | `OSP_API_KEY_AUTH` | ключ и `Authorization` вместе | убрать `Authorization` |
| 400 | `PGRST100` | ошибка разбора запроса; `;`, `#` или байт NUL (`%00`) в параметрах; `\` в названии параметра, `order`, `columns`, `on_conflict`; `select`, `columns`, `on_conflict`, `or` / `and` или `not.in.(…)`, не разбирающиеся целиком (например, пустой элемент `select`: `,id`); параметр без `=`; больше 200 параметров или 100 связей в `select` | исправить запрос |
| 400 | `PGRST102` | байт NUL (`\u0000`) в имени поля тела записи или аргумента функции | исправить тело |
| 401 | `OSP_API_KEY_MISSING` / `_INVALID` / `_REVOKED` / `_EXPIRED` | нет ключа / неверный / отозван / истёк | остановиться, сообщить человеку |
| 403 | `OSP_API_KEY_SCOPE` | ключ другого вида (расценки, EstiMat…) | нужен ключ «Тендеры» |
| 403 | `42501` | таблица, действие, колонка (в том числе закрытая или несуществующая колонка контрагентов, 4.3) или связь в `select` ключу закрыты; либо функция требует пользователя | не повторять |
| 409 | `23505` | нарушение уникальности (например, участник уже добавлен) | считать «уже сделано» или перечитать |
| 400 | `23514` / `22P02` / `23502` | нарушение CHECK / неверный тип / пустое обязательное поле | исправить данные |
| 429 | `OSP_RATE_LIMIT` | предел | ждать `Retry-After` |
| 429 | `OSP_UPLOADS_PENDING` | файлы: слишком много незавершённых загрузок (раздел 7) | завершить начатые, ждать `Retry-After` |
| 413 | `OSP_FILE_TOO_LARGE` | файлы: больше предела категории | не повторять |
| 409 | `OSP_NOT_UPLOADED` / `OSP_SIZE_MISMATCH` / `OSP_KEY_REUSE` | файлы: `confirm` без успешного `PUT`, другой размер или чужой `operation_id` | загрузить заново (для `OSP_KEY_REUSE` — с новым `operation_id`) |
| 503 | `OSP_UNAVAILABLE`, `OSP_READONLY` | отказ до обращения к базе: сервис недоступен; `OSP_READONLY` — запись временно закрыта (перенос данных) | повторить позже, любой метод |
| 503 / 504 | `PGRST000`…`PGRST003` | сервис данных не ответил; **запись могла выполниться** | `GET` — повторить с паузой; запись — сначала проверить чтением (6.6) |

## 3. Данные: шлюз `/api/db/*` (PostgREST)

- Таблица: `GET|POST|PATCH|DELETE /api/db/<таблица>?<параметры>`. Функция: `POST /api/db/rpc/<функция>` с JSON аргументов.
- **Не больше 1000 строк** на ответ, даже при большем `limit`. Листайте `limit` + `offset` при **устойчивом порядке**
  (`order=...,id.asc`). Общее число — заголовок `Prefer: count=exact` → `Content-Range: 0-999/12345`.
- Символы `;` и `#` в строке запроса запрещены (`400`). Значения в фильтрах кодируйте (`encodeURIComponent`) — тогда они
  приходят как `%3B` и `%23`. Обратная косая черта в названиях параметров, `order`, `columns`, `on_conflict` — тоже `400`,
  как и байт NUL (`%00`) где угодно в строке запроса или в имени поля тела.
- `select`, `columns`, `on_conflict`, `or` / `and` и `not.in.(…)` должны разбираться целиком: пустой элемент в `select`
  (`,id`, `id,,status`, `id,`), лишние символы после закрывающей скобки и параметр без `=` — `400`.
- В одном запросе — не больше 200 параметров и 100 связей в `select` (`400`); списки значений передавайте одним `in.(…)`.

| Задача | Запрос |
|---|---|
| Колонки | `select=id,status,objects(name)` — связи по внешнему ключу; псевдоним `winner:counterparties!winner_counterparty_id(id,name)` |
| Равно / не равно | `status=eq.Завершен`, `status=neq.Перезапуск` |
| Список | `id=in.(uuid1,uuid2)` (длинные списки — порциями по 100–200) |
| null | `deleted_at=is.null`, `deleted_at=not.is.null` |
| Сравнение | `start_date=gte.2026-01-01`, `updated_at=gt.2026-12-15T00:00:00Z` |
| Поиск | `work_description=ilike.*кровля*` |
| Или | `or=(department.is.null,department.eq.construction)` |
| Порядок | `order=start_date.desc.nullslast,id.asc` |
| Создать | `POST` + JSON-объект или массив, `Prefer: return=representation` — вернёт строки |
| Изменить | `PATCH ?id=eq.<uuid>` + JSON с изменяемыми полями (**всегда с фильтром**) |
| Удалить | `DELETE ?id=eq.<uuid>` (**всегда с фильтром**) |
| Вставить или обновить | `POST ?on_conflict=tender_id,counterparty_id` + `Prefer: resolution=merge-duplicates` |

Для запроса со `select` и записи с `Prefer: return=representation` ключу нужно и право чтения таблицы — у таблиц ниже оно есть.

## 4. Модель данных

Список колонок ниже — рабочий минимум. Полный набор колонок строки: `GET /api/db/<таблица>?select=*&limit=1`.

### 4.1. `tenders` — тендер (основной и «на материалы»)

| Колонка | Тип | Смысл |
|---|---|---|
| `id` | uuid | |
| `public_tender_number` | int | № тендера; **ставит база** (последовательность, уникален), не передавать |
| `tender_type` | `main` \| `materials` | основной или тендер на материалы |
| `parent_tender_id` | uuid | у `materials` — основной тендер (у `main` — только null, CHECK) |
| `department` | `construction` \| `warranty` \| `joint` \| `other` | раздел: ОС, ГО, совместные, «Прочее». `null` в старых строках = `construction` |
| `object_id` | uuid → `objects` | объект |
| `custom_object_name` | text | объект словами — только у `other` без `object_id` |
| `work_description` | text, **обязательно** | вид работ (заголовок тендера) |
| `status` | text | см. 4.2 |
| `start_date`, `end_date` | date | сроки работ подрядчика (`end_date >= start_date`) |
| `tender_start_date`, `tender_end_date` | date | сроки тендерной процедуры |
| `vor_start_date`, `vor_end_date` | date | подготовка ВОР |
| `winner_counterparty_id` | uuid → `counterparties` | первый победитель (список — `tender_winners`) |
| `responsible_contact_id`, `cost_plan_responsible_id`, `vor_responsible_id` | uuid → `contacts` | ответственные |
| `vor_status`, `materials_status` | `not_started` \| `in_progress` \| `completed` \| `not_required` | |
| `cost_plan_status` | то же + `awaiting_kp` | |
| `vor_division` | `monolith` \| `nvf_spk` \| `general` \| `hvac_water` \| `electrical` \| `finishing` \| null | |
| `tender_package_link`, `vor_link`, `cost_plan_link`, `summary_proposal_link`, `materials_proposal_link` | text | ссылки |
| `folder_path` | text | путь к папке (свободный текст) |
| `notes` | text | примечание |
| `restarted_by_tender_id` | uuid | каким тендером перезапущен (пока статус «Перезапуск») |
| `tg_published`, `tg_skip`, `rd_checked`, `completion_letter_sent` (+ `_at`, `_by`) | bool | отметки |
| `deleted_at` | timestamptz | **мягкое удаление**: не null — в корзине |
| `created_at`, `updated_at` | timestamptz | `updated_at` ставит база |

### 4.2. Статусы `tenders.status` (точные строки)

- Основной тендер: `Заявка на тендер` (не для `construction`), `Подготовка ВОР`, `Идет тендерная процедура`,
  `Подведение итогов`, `Завершен`, `Приостановка тендера`, `Перезапуск`.
- Начальный: `construction` — `Подготовка ВОР`; остальные — `Заявка на тендер`. **Умолчание базы — `Заявка на тендер`**:
  передавайте статус явно. У старых тендеров ОС `Заявка на тендер` показывается как `Подготовка ВОР`.
- Тендер на материалы: `Не начат`, `В работе`, `Завершён` (**с ё**), `Не требуется`.

### 4.3. Связанные таблицы

| Таблица | Ключевые колонки | Ключу можно |
|---|---|---|
| `tender_counterparties` — участники | `id`, `tender_id`, `counterparty_id` (пара уникальна), `status` (`request_sent` «Запрос отправлен» \| `accepted_for_work` «Принято в работу» \| `proposal_provided` «КП предоставлено» \| `declined` «Отказ»), `notes`, `sort_order`, `invited_at`, `proposal_link` | всё |
| `tender_winners` — победители | `id`, `tender_id`, `counterparty_id` (пара уникальна), `scope_note`, `created_at` | чтение, вставка, удаление (изменения нет — удалить и вставить) |
| `tender_audit_log` — история тендера | `tender_id`, `event_type`, `field_name`, `old_value` jsonb, `new_value` jsonb, `description`, `changed_by_name`, `changed_by_role`, `changed_at` | чтение, вставка (изменить и удалить нельзя) |
| `tender_docs` — карточки вкладки «Документы» | `id`, `tender_id`, `title`, `description`, `is_final`, `section` (`tz` \| `schedule` \| `bsm` \| null = «Прочие»; у `is_final` — только null), `sort_order`, `created_by_name`, `updated_by_name` | всё |
| `tender_doc_links` — ссылки карточки | `id`, `tender_doc_id`, `title`, `url`, `sort_order` | чтение, вставка, удаление |
| `counterparties` — контрагенты | `id`, `name`, `inn`, `kpp`, `status` (`active` \| `inactive` \| `blacklist`), `deleted_at`, `counterparty_number` | чтение (кроме закрытых колонок, см. ниже); вставка **только** колонок `name`, `inn`, `status` |
| `counterparty_audit_log` | `counterparty_id`, `event_type`, `description`, `changed_by_name`, `changed_by_role` | чтение, вставка |
| `objects` — объекты | `id`, `name`, `status` (`main_construction` — ОС, `warranty_service` — ГО, …), `address` | чтение |
| `contacts` | сотрудники для полей ответственных (`contacts.id`, `full_name`). `employee_directory` ключу отвечает пустым списком: справочник виден только вошедшему сотруднику | чтение |
| `object_documents`, `object_staff`, `object_site_contacts` | документы и состав объекта | чтение (у первых двух — только часть колонок, перечисляйте их в `select`) |
| `tender_proposal_files` | файлы КП: `tender_id`, `counterparty_id`, `s3_document_id`, `file_kind` (`commercial_proposal` \| `attachment`), `proposal_group_id`, `version_label` | чтение, вставка |
| `tender_counterparty_proposals` | строки КП участников | всё — это ручная правка «Сравнения КП»; только по позициям текущей версии ВОР (иначе отказ базы). Загрузка КП из файла — функция, ключу закрыта (5.3) |
| `tender_estimate_items`, `tender_estimate_versions` | ВОР тендера по версиям | чтение |
| `tender_rd_codes` | шифры РД тендера: `tender_id`, `code`, `title`, `notes`, `sort_order` | всё |
| `tender_rd_document_codes` | связь файла РД с шифром: `document_id`, `rd_code_id` | чтение, вставка, удаление |
| `vor_requests` | заявки на ВОР без тендера: `request_number`, `department` (`construction` \| `joint`), `object_id`, `work_description`, `vor_status`, `vor_division`, `tender_id`, `deleted_at` | чтение, вставка, изменение |
| `vor_rd_sets` | комплекты РД: `tender_id` или `vor_request_id`, `rd_set`, `vor_ready`, `vor_due_date`, `link`, `note`, `sort_order` | всё |
| `tender_supply_*`, `tender_vor_supply_rates`, `tender_work_rates`, `tender_work_position_notes`, `tender_work_rate_log` | расценки снабжения и работ | как в веб-версии; журналы и `tender_supply_progress`, `tender_supply_import_state` — только чтение |
| `tender_bid_requests`, `tender_bid_supply_access`, `cost_plan_calc_file_log`, `cost_plan_compensation` | заявки подрядчиков, доступ к ценам снабжения, планы затрат | чтение |
| `app_settings`, `section_templates`, `departments`, `company_departments`, `public_open_tenders`, `cost_plan_economists`, `counterparty_contacts` | справочники | чтение |

**Закрытые колонки `counterparties`:** `focus_data`, `focus_details`, `focus_report_date`, `focus_imported_at`, `ogrn`,
`full_name` — `403` в `select`, условиях, `order`, связях (`counterparties(ogrn)`) и теле записи. `select=*` и
`counterparties(*)` отдают остальные колонки. Эти сведения — в отдельном API «Контрагенты» со своим ключом
([`COUNTERPARTIES_API.md`](COUNTERPARTIES_API.md)). Имя колонки `counterparties`, которого в таблице нет (опечатка,
имя функции), — тоже `403`, а не `400`.

**Закрыто ключу:** удаление строк `tenders` (только мягкое, через `deleted_at`), запись `objects` и `app_settings`, таблица
`s3_documents` (в том числе связь `s3_documents` в `select` — файлы читайте через раздел 7), всё вне перечисленного.

### 4.4. Выборка реестра как в веб-версии

```
GET /api/db/tenders?select=*,objects(name,status,address,map_link),winner:counterparties!winner_counterparty_id(id,name,status),tender_winners(counterparty_id,scope_note,counterparties(id,name,status)),responsible_contact:contacts!responsible_contact_id(id,full_name),cost_plan_responsible:contacts!cost_plan_responsible_id(id,full_name),vor_responsible:contacts!vor_responsible_id(id,full_name),materials_tender:tenders!parent_tender_id(id,status,summary_proposal_link,cost_plan_status,cost_plan_link,materials_proposal_deadline,materials_proposal_link)&tender_type=eq.main&deleted_at=is.null&or=(department.is.null,department.eq.construction)&order=start_date.desc.nullslast,id.asc&limit=1000&offset=0
```

`materials_tender` приходит массивом — берите `[0]`. Раздел ГО: вместо `or=(…)` — `department=eq.warranty`.
Карточка тендера: тот же `select` и `id=eq.<uuid>`; участники — `GET /api/db/tender_counterparties?select=*,counterparties(id,name,inn,status)&tender_id=eq.<uuid>&order=sort_order.asc.nullslast,id.asc`.

## 5. Что веб-версия делает и что из этого доступно боту

### 5.1. Доступно полностью

Реестры и карточки; создание и правка тендеров; статусы; участники; победители и завершение; карточки и ссылки
«Документов»; файлы тендера, карточек и заявок на ВОР (загрузка, список, скачивание, переименование, описание, удаление,
версии); шифры РД; комплекты РД; заявки на ВОР; мягкое удаление и восстановление; история.

### 5.2. Доступно, но правила — на боте

Перенос тендера между разделами, закрытие тендера ОС, запуск процедуры ОС — база ключ **не остановит**. Правила — раздел 6.

### 5.3. Функции базы

У ключа нет пользователя, поэтому почти все функции, проверяющие права, ему отказывают.

| Функция | Для ключа |
|---|---|
| `tender_compare_proposals`, `supply_rate_suggestions`, `supply_rate_origins`, `supply_suggestion_counts` | **работают** (только чтение) |
| `tender_proposal_replace` (загрузка КП участника) | `42501` «Нет права загрузки КП» |
| `tender_estimate_replace` (загрузка ВОР тендера) | `42501` |
| `bid_decide`, `bid_supply_decide`, `bid_supply_grant`, `bid_supply_list`, `bid_supply_items` (заявки подрядчиков и цены снабжения для них) | `42501` |
| `supply_rate_carry`, `supply_vor_adopt`, `supply_estimate_rename`, `supply_revisions_review` | `42501` «Нет права менять расценки снабжения» |
| `supply_autofill` | отвечает `0` и **ничего не меняет** |
| `list_sto_employees`, `list_supply_employees` | отвечают пустым списком |

Итого: **загрузить КП и ВОР в разбор из книги бот не может**; файл КП/ВОР загрузить как файл — может. `42501` — не повторять.

## 6. Обязанности бота (то, что в веб-версии делает клиент или проверка с пользователем)

### 6.1. История — пишет бот

Каждое изменение тендера веб-версия сопровождает строкой `tender_audit_log`. Сервер **не** проставит автора ключу —
передавайте `changed_by_name: "API: <имя бота>"` и `changed_by_role: "api"`. Строку нельзя изменить или удалить.

```json
{ "tender_id": "<uuid>", "event_type": "status_changed", "field_name": "status",
  "old_value": "Подготовка ВОР", "new_value": "Идет тендерная процедура",
  "description": "Статус: Подготовка ВОР → Идет тендерная процедура",
  "changed_by_name": "API: Бот тендеров", "changed_by_role": "api" }
```

| Действие | `event_type` | `field_name` | `old_value` / `new_value` | `description` |
|---|---|---|---|---|
| Создание | `created` | — | — / объект созданных полей | `Тендер создан` (у дочернего: `Тендер на материалы создан автоматически`) |
| Смена статуса | `status_changed` | `status` | строки статусов | `Статус: A → B` |
| Правка поля | `field_updated` | имя колонки | прежнее / новое | `Изменено: <подпись поля>` |
| Перенос раздела | `field_updated` | `department` | прежний / новый | `Раздел: ОС → ГО` |
| Участник добавлен | `participant_added` | `participants` | — / `{"id","name"}` | `Добавлен участник: <имя>` |
| Участник убран | `participant_removed` | `participants` | `{"id","name"}` / — | `Удалён участник: <имя>` |
| Статус участника | `participant_status` | `participant_status` | `{"tc_id","cp_name","text"}` (`tc_id` — `tender_counterparties.id`, `text` — подпись статуса) | `Статус участника (<имя>): Запрос отправлен → КП предоставлено` |
| Победители | `winner_assigned` | — | прежний `winner_counterparty_id` / `{"winners":[…]}` | `Назначены победители: A (объём), B` |
| Запуск процедуры ОС | `launch_checklist` | `launch_checklist` | — / `{"status","from_status","items":{…}}` | `Чек-лист запуска тендерной процедуры закрыт: ВОР, РД, ТЗ, Вендор-лист, ГПР — согласовано; БСМ — согласовано` (или `БСМ — не отмечен (необязательно)`) |

### 6.2. Создание тендера

1. Объект: `construction` — объект с `objects.status = main_construction`; `warranty` — `warranty_service`; `joint` — любой;
   `other` — объект или `custom_object_name`.
2. `POST /api/db/tenders` (`Prefer: return=representation`, `select=id,public_tender_number`) с `tender_type: "main"`,
   `department`, `object_id`, `work_description`, `status` (начальный из 4.2), необязательно — сроки, `notes`.
3. История `created`.
4. **Только `construction`:** создать дочерний тендер на материалы — `tender_type: "materials"`, `parent_tender_id: <id>`,
   те же `object_id`, `work_description`, `start_date`, `end_date`, `department`, `status: "Не начат"`; история `created` у него.

### 6.3. Правка и статусы

- Меняете `work_description` основного тендера — тем же `PATCH` обновите дочерние: `PATCH /api/db/tenders?parent_tender_id=eq.<id>`.
- Уход из статуса `Перезапуск` — `restarted_by_tender_id: null`.
- **Запуск процедуры ОС** (`construction`, `main`, переход в `Идет тендерная процедура`): сначала строка истории
  `launch_checklist`, где отмечены обязательные пункты `vor`, `rd`, `tz`, `vendor_list`, `gpr` (необязательный — `bsm`):
  `{"status":"Идет тендерная процедура","from_status":"<прежний>","items":{"vor":true,"rd":true,"tz":true,"vendor_list":true,"gpr":true,"bsm":false}}`;
  только после её успешной записи — `PATCH status`. Не все обязательные пункты выполнены — статус не менять.
- **Перезапуск:** новый тендер создаётся как в 6.2; у старого — `status: "Перезапуск"`, `restarted_by_tender_id: <новый id>` и история.

### 6.4. Участники и победители

- Добавить участника: `sort_order = max(sort_order) + 10`, `status: "request_sent"`; история `participant_added`.
  Кандидаты — `counterparties?status=eq.active&deleted_at=is.null`. Повтор пары `(tender_id, counterparty_id)` — `409`.
- **Завершение тендера** (`status: "Завершен"`):
  1. Нужен хотя бы один победитель. **Для `construction` / `main` дополнительно** нужно подписанное понятийное соглашение:
     карточка `tender_docs` тендера (обычно `title = "Понятийное соглашение"`), в которой есть файл с
     `doc_category = "concept_agreement_signed"` (проверка — действие `list` по `owner_id` карточки). **База этого не
     проверит** — без соглашения тендер ОС не завершать.
  2. `PATCH /api/db/tenders?id=eq.<id>`: `status: "Завершен"`, `winner_counterparty_id: <первый победитель>`,
     `restarted_by_tender_id: null`.
  3. `DELETE /api/db/tender_winners?tender_id=eq.<id>`, затем `POST` всех победителей `{tender_id, counterparty_id, scope_note}`.
  4. История `status_changed`, затем `winner_assigned`.
- Победитель **не из участников** добавляется только в `tender_winners`, не в `tender_counterparties`.
- Нового контрагента можно создать: `POST /api/db/counterparties` с `name`, `inn` (10 или 12 цифр либо null),
  `status: "active"` (другие колонки — `403`) и строкой `counterparty_audit_log`
  `{counterparty_id, event_type: "created", description: "Добавлен при завершении тендера № N", changed_by_name, changed_by_role}`.
  Сначала ищите существующего по ИНН.
- Тендер на материалы завершается сменой `status` на `Завершён` без проверок.

### 6.5. Перенос раздела, удаление

- Перенос (в веб-версии — только администратор; **база ключ не остановит**): `PATCH department` + `status`, допустимый в новом
  разделе; не в паре с `Завершен`; `custom_object_name: null`, если раздел не `other`. Дочерние тендеры на материалы
  (`parent_tender_id`, включая удалённые) — тот же `department` и `object_id`. Переносите в `construction`, а дочернего
  тендера на материалы никогда не было, — создайте его (как в 6.2). Переносите только по явной команде человека.
  № тендера не меняется.
- Удалить: `PATCH deleted_at: <now>` у тендера и `PATCH ?parent_tender_id=eq.<id>` у дочерних. Восстановить — `deleted_at: null`.

### 6.6. Идемпотентность

- Создание тендера не идемпотентно: перед повтором после сбоя ищите созданный (`work_description`, `object_id`,
  `created_at=gte.<время попытки>`).
- Участник и победитель — уникальная пара: повтор даёт `409`, это «уже есть».
- Исход записи неизвестен (`503 PGRST000`, другой `5xx`, обрыв, тайм-аут) — не повторяйте вслепую, сначала прочитайте.
  Строки истории и контрагенты не уникальны: ищите строку по `tender_id`, `event_type` и времени, контрагента — по ИНН.
  `PATCH` и `DELETE` с фильтром повторяйте, только если перечитанные строки ещё не изменены.
- Файлы: `operation_id` (UUID v7) — ключ операции, повтор `upload`/`confirm` с тем же файлом возвращает `already: true`.

## 7. Файлы: `POST /api/tenders-api/v1/files`

Тело — JSON с полем `action`. Владелец файла:

| `owner_type` | `owner_id` | Категории `category` (`doc_category`) |
|---|---|---|
| `tender` | `tenders.id` | `tender_package` (тендерный пакет), `rd` (РД), `vor_statement` (ВОР, с версиями), `vor` (прежняя ВОР), `work_doc` (документ к цене работы), `supply_doc` (документ поставщика); без категории — прочие и файлы КП |
| `tender` | `tender_docs.id` (карточка) | `concept_agreement_template`, `concept_agreement_signed` (веб-версия принимает PDF, Word или скан до 50 МБ — соблюдайте это и в боте); без категории — прочие |
| `general` | `vor_requests.id` | `vor_request_rd`, `vor_request_vor` (с версиями) |

Предел файла — 100 МБ, для `vor`, `vor_statement`, `rd`, `tender_package`, `vor_request_*` — 300 МБ.

| `action` | Поля | Ответ |
|---|---|---|
| `list` | `owner_type`, `owner_id`, `offset` (по 500) | `{files:[{id,s3_key,file_name,mime_type,size_bytes,doc_category,uploaded_by_name,created_at,version_group_id,…,has_notes}], offset, next_offset}` |
| `upload` | `operation_id` (UUID v7), `owner_type`, `owner_id`, `file_name`, `mime_type`, `size_bytes` (int), `category`?, `sha256`? (hex) | `{s3_key, presigned_url, expires_in}`; такой файл уже есть — `{already:true, document}` |
| (загрузка) | `PUT presigned_url`, тело — файл, заголовки `Content-Type` = `mime_type` и `Content-Length` = `size_bytes` | 200 от хранилища |
| `confirm` | те же поля, что у `upload`, + `notes`?, `folder_date`? (`YYYY-MM-DD`), `version_of`? (id файла, новой версией которого стал этот) | `{document}` или `{already:true, document}` |
| `download` | `s3_key`, `file_name`?, `download: true`? (имя для сохранения) | `{presigned_url, expires_in}` — скачать `GET` без ключа, ссылка живёт час |
| `rename` | `s3_key`, `file_name` (расширение менять нельзя; без `\ / : * ? " < > \|`) | `{document}` |
| `delete` | `s3_key` | `{ok:true}` (повтор — `already:true`) |
| `version` | `document_id`, `version_of` (id файла-основы; `null` — сделать файл самостоятельным); только `vor_statement` и `vor_request_vor` | `{document}` |
| `supply-notes` | `document_id`, `notes` (распознанные строки), `only_if`? (прежнее значение); только `supply_doc` | `{ok:true, changed}` |

Действие `describe` есть только у файлов заявок на ДС и ключу недоступно.

Порядок загрузки: `upload` → `PUT` → `confirm`. Без `confirm` файла в портале нет, а объект удаляется через час. Не больше
20 незавершённых загрузок (2 ГБ) на ключ за час.

Файл РД с шифрами: `upload`/`confirm` с `category: "rd"`, затем `POST /api/db/tender_rd_document_codes`
`[{document_id: <document.id>, rd_code_id}]`; не удалось связать — удалите файл.

## 8. Минимальный клиент (Python, `requests`)

```python
import os, time, uuid, requests

BASE = "https://tender.su10.ru"
S = requests.Session()
S.headers.update({"X-API-Key": os.environ["OSP_TENDERS_KEY"], "Content-Type": "application/json"})
ACTOR = {"changed_by_name": "API: Бот тендеров", "changed_by_role": "api"}

NOT_STARTED = {"OSP_UNAVAILABLE", "OSP_READONLY"}  # отказ до обращения к базе: повторить можно и запись

def error_code(r):
    try:
        return r.json().get("code")
    except (ValueError, AttributeError):
        return None

def call(method, path, *, params=None, json=None, prefer=None, retries=5):
    headers = {"Prefer": prefer} if prefer else {}
    for attempt in range(retries):
        try:
            r = S.request(method, BASE + path, params=params, json=json, headers=headers, timeout=130)
        except (requests.ConnectionError, requests.Timeout):
            if method != "GET":
                raise  # исход записи неизвестен: сначала проверить чтением (6.6)
            time.sleep(2 ** attempt)
            continue
        if r.status_code == 429 or (r.status_code >= 500 and (method == "GET" or error_code(r) in NOT_STARTED)):
            time.sleep(int(r.headers.get("Retry-After", 2 ** attempt)))
            continue
        if r.status_code >= 400:
            raise RuntimeError(f"{method} {path}: {r.status_code} {r.text[:500]}")
        return r.json() if r.content else None
    raise RuntimeError(f"{method} {path}: повторы исчерпаны")

def select_all(table, params):
    rows, offset = [], 0
    while True:
        page = call("GET", f"/api/db/{table}", params={**params, "limit": 1000, "offset": offset})
        rows += page
        if len(page) < 1000:
            return rows
        offset += 1000

def audit(tender_id, event_type, description, field_name=None, old=None, new=None):
    call("POST", "/api/db/tender_audit_log", json={"tender_id": tender_id, "event_type": event_type,
         "field_name": field_name, "old_value": old, "new_value": new, "description": description, **ACTOR})

def set_status(tender, new_status):
    call("PATCH", "/api/db/tenders", params={"id": f"eq.{tender['id']}"}, json={"status": new_status})
    audit(tender["id"], "status_changed", f"Статус: {tender['status']} → {new_status}", "status", tender["status"], new_status)

def upload_file(owner_type, owner_id, path, mime, category=None):
    size = os.path.getsize(path)
    meta = {"operation_id": str(uuid.uuid7()),  # Python 3.14+; иначе — библиотека uuid7
            "owner_type": owner_type, "owner_id": owner_id, "file_name": os.path.basename(path),
            "mime_type": mime, "size_bytes": size, **({"category": category} if category else {})}
    up = call("POST", "/api/tenders-api/v1/files", json={"action": "upload", **meta})
    if up.get("already"):
        return up["document"]
    with open(path, "rb") as f:
        requests.put(up["presigned_url"], data=f, headers={"Content-Type": mime, "Content-Length": str(size)},
                     timeout=600).raise_for_status()
    return call("POST", "/api/tenders-api/v1/files", json={"action": "confirm", **meta})["document"]
```

## 9. Чек-лист для бота

- [ ] Ключ — из секрет-хранилища, только в `X-API-Key`; при `401`/`403` по ключу — остановка и сообщение человеку.
- [ ] Запись с неясным исходом (`PGRST000`, тайм-аут, обрыв) не повторяется вслепую — сначала чтение (6.6).
- [ ] Все выборки — с `deleted_at=is.null` (если удалённые не нужны) и устойчивым порядком; листание по 1000.
- [ ] Каждое изменение тендера — строка `tender_audit_log` с `changed_by_name` / `changed_by_role`.
- [ ] Статусы — только точные строки из 4.2; начальный статус — явно.
- [ ] Тендер ОС: дочерний тендер на материалы при создании; чек-лист при запуске; соглашение и победитель при завершении.
- [ ] Перенос раздела и удаление — только по явной команде человека.
- [ ] Никаких `DELETE` без фильтра и `PATCH` без фильтра.
- [ ] Загрузку КП и ВОР в разбор не обещать: функции требуют пользователя (5.3).
- [ ] Ответ функции проверять по таблице 5.3: `0` или пустой список у части функций означает «ключу недоступно», а не «нечего делать».
