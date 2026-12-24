# API «Тендеры» для внешних процессов

Всё, что раздел «Тендеры» веб-версии (с «Тендерами на материалы» и «ВОРами и РД») делает с данными и файлами, доступно
программе по служебному ключу. Только новый портал (tender.su10.ru); на прежнем — `503`.

## Ключ

- Выпускает администратор: «Администрирование» → «Доступ к API» → «Выпустить ключ» → «Тендеры: полный доступ
  (служебный ключ)». Ключ показывается один раз. Нужна миграция `20270328_api_keys_tenders` — без неё выпуск отвечает `503`.
- Передаётся **только** в заголовке `X-API-Key`. В адресе (`?key=`) не принимается. Ключ вместе с заголовком
  `Authorization` — `400`.
- **Служебный, без учётки.** В базу запрос уходит служебной ролью: правила базы по строкам не действуют (видны все строки
  таблиц разделов, в том числе удалённые и вне охвата объектов), запреты «без вошедшего — без проверки» не срабатывают
  (закрытие тендера ОС без понятийного соглашения и победителя, перенос тендера между разделами), автор в журналах и у
  файлов пуст (у файлов — «API: <название ключа>»). Функции, которым нужен вошедший пользователь, ключу отказывают или
  ничего не делают (ниже).
  Храните ключ как пароль администратора; при утечке — «Отозвать».
- Пределы на ключ: до 600 запросов в минуту, до 8 одновременно. Неверный ключ с одного адреса — не больше 60 попыток
  в минуту.
- Каждый вызов — в журнале ключа («Доступ к API» → «Журнал»): `tenders:<таблица>`, `tenders:rpc/<функция>`,
  `tenders:files:<действие>`.

Проверка ключа:

```bash
curl -H "X-API-Key: $OSP_KEY" https://tender.su10.ru/api/tenders-api/v1/me
```

## Данные: `/api/db/*`

Тот же шлюз и тот же язык запросов PostgREST, что у веб-версии.

| Что | Запрос |
|---|---|
| Список | `GET /api/db/tenders?select=id,public_tender_number,work_description,status&tender_type=eq.main&deleted_at=is.null&department=eq.construction&order=start_date.desc.nullslast,id&limit=100&offset=0` |
| Со связями | `GET /api/db/tenders?select=*,objects(name),tender_counterparties(*)&id=eq.<uuid>` |
| Создать | `POST /api/db/tenders` + JSON, `Prefer: return=representation` |
| Изменить | `PATCH /api/db/tenders?id=eq.<uuid>` + JSON |
| Удалить | `DELETE /api/db/tender_counterparties?id=eq.<uuid>` |
| Вставить или обновить | `POST` + `Prefer: resolution=merge-duplicates` + `?on_conflict=<колонки>` |
| Функция | `POST /api/db/rpc/<функция>` + JSON аргументов |

Не больше **1000 строк** на запрос — листайте `limit`/`offset` с устойчивым порядком (в конце `id`). Ответы и отказы —
как у PostgREST: `{ code, message, details, hint }`; отказ прав — `403`, код `42501`.

В строке запроса символы `;` и `#` кодируйте (`%3B`, `%23`), обратную косую черту не используйте в названиях параметров,
`order`, `columns` и `on_conflict`, а байт NUL (`%00`) — нигде, в том числе в именах полей тела. `select`, `columns`,
`on_conflict`, `or` / `and` и `not.in.(…)` должны разбираться целиком: пустой элемент в `select` (`,id`,
`id,,status`, `id,`), лишние символы после закрывающей скобки и параметр без `=` — `400` (`PGRST100`). Так же отвечает запрос, в котором больше
200 параметров или больше 100 связей в `select`.

Запись (`POST`, `PATCH`, `DELETE`, функция) после `503 PGRST000` не повторяйте вслепую: она могла выполниться — сначала
проверьте чтением ([`TENDERS_API_AGENT.md`](TENDERS_API_AGENT.md), §2 и §6.6).

**Закрытые колонки контрагентов** — `focus_data`, `focus_details`, `focus_report_date`, `focus_imported_at`, `ogrn`,
`full_name`: ни в `select`, ни в условиях, сортировке, связях и теле записи (`403`). `select=*` у `counterparties` отдаёт
остальные колонки. Расширенные сведения — отдельный [API «Контрагенты»](COUNTERPARTIES_API.md) со своим ключом.

**Таблицы разделов** (чтение; запись — где её делает веб-версия): `tenders`, `tender_counterparties`,
`tender_counterparty_proposals`, `tender_winners`, `tender_docs`, `tender_doc_links`, `tender_audit_log`,
`tender_rd_codes`, `tender_rd_document_codes`, `vor_rd_sets`, `vor_requests`, `tender_proposal_files`,
`tender_bid_requests`, `tender_bid_supply_access`, `tender_estimate_items`, `tender_estimate_versions`, `tender_supply_*`,
`tender_vor_supply_rates`, `tender_work_rates`, `tender_work_rate_log`, `tender_work_position_notes`,
`cost_plan_calc_file_log` и `cost_plan_compensation` (чтение), `counterparties` (чтение и добавление `name`, `inn`,
`status`), `counterparty_audit_log`, `object_documents` и `object_staff` (чтение части колонок), `object_site_contacts`
(чтение).

**Справочники** (только чтение): `objects`, `counterparties`, `counterparty_contacts`, `contacts`, `employee_directory`,
`departments`, `company_departments`, `app_settings`, `section_templates`, `public_open_tenders`, `cost_plan_economists`.

**Функции**: ключу без пользователя работают `tender_compare_proposals`, `supply_rate_suggestions`,
`supply_rate_origins`, `supply_suggestion_counts`. Шлюз пропускает и остальные функции разделов, но они проверяют
пользователя: отвечают `42501`, а `supply_autofill` и списки сотрудников — молча пустым результатом. Подробно, с
обязанностями бота, — [`TENDERS_API_AGENT.md`](TENDERS_API_AGENT.md).

Точный перечень — карта `server/osp-api/src/data/db-sections.json`: ключу доступно правило с разделом `tenders`,
`tenders_materials` или `vors`, а «любой сотрудник» — только чтение справочников из списка выше. Всё остальное (договоры,
задачи, заявки, пользователи, связь `s3_documents` в `select`) — `403`.

## Файлы: `POST /api/tenders-api/v1/files`

Владельцы: `owner_type: "tender"` (тендер или документ вкладки «Документы» — `tender_docs.id`) и `owner_type: "general"`
(заявка на ВОР — `vor_requests.id`). Тело — JSON, поле `action`:

| action | Поля | Ответ |
|---|---|---|
| `list` | `owner_type`, `owner_id`, `offset` | `{ files, offset, next_offset }` по 500; без `notes`, есть `has_notes` |
| `upload` | `owner_type`, `owner_id`, `file_name`, `operation_id` (UUID v7, он же будущий `id` файла), `size_bytes`, `mime_type`, `category`?, `sha256`? | `{ s3_key, presigned_url, expires_in }`; уже загружен — `{ already: true, document }` |
| — | `PUT presigned_url` с телом файла, заголовки `Content-Type` и `Content-Length` — как заявлены | |
| `confirm` | те же поля, что у `upload` (+ `notes`, `folder_date`, `version_of`) | `{ document }` |
| `download` | `s3_key`, `file_name`?, `download: true`? | `{ presigned_url, expires_in }` (ссылка живёт час) |
| `rename` | `s3_key`, `file_name` (расширение менять нельзя) | `{ document }` |
| `delete` | `s3_key` | `{ ok: true }` |
| `version` | `document_id`, `version_of` (`null` — сделать файл самостоятельным); только списки ведомостей ВОР | `{ document }` |
| `supply-notes` | `document_id`, `notes`, `only_if`?; только документ поставщика расценки снабжения (`supply_doc`) | `{ ok: true, changed }` |

Действие `describe` есть только у файлов заявок на ДС и ключу недоступно.

Повтор `upload`/`confirm` с тем же `operation_id` и тем же файлом безопасен (`already: true`). Предел файла — 100 МБ
(тендерный пакет, ВОР и РД — 300 МБ).

```bash
curl -H "X-API-Key: $OSP_KEY" -H "Content-Type: application/json" \
  -d '{"action":"list","owner_type":"tender","owner_id":"<uuid тендера>"}' \
  https://tender.su10.ru/api/tenders-api/v1/files
```
