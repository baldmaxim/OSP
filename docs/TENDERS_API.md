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
  файлов пуст (у файлов — «API: <название ключа>»). Функции, которым нужен вошедший пользователь, могут отказать.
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
| Список | `GET /api/db/tenders?select=id,public_tender_number,description,status&department=eq.construction&order=created_at.desc,id&limit=100&offset=0` |
| Со связями | `GET /api/db/tenders?select=*,objects(name),tender_counterparties(*)&id=eq.<uuid>` |
| Создать | `POST /api/db/tenders` + JSON, `Prefer: return=representation` |
| Изменить | `PATCH /api/db/tenders?id=eq.<uuid>` + JSON |
| Удалить | `DELETE /api/db/tender_counterparties?id=eq.<uuid>` |
| Вставить или обновить | `POST` + `Prefer: resolution=merge-duplicates` + `?on_conflict=<колонки>` |
| Функция | `POST /api/db/rpc/<функция>` + JSON аргументов |

Не больше **1000 строк** на запрос — листайте `limit`/`offset` с устойчивым порядком (в конце `id`). Ответы и отказы —
как у PostgREST: `{ code, message, details, hint }`; отказ прав — `403`, код `42501`.

**Таблицы разделов** (чтение; запись — где её делает веб-версия): `tenders`, `tender_counterparties`,
`tender_counterparty_proposals`, `tender_winners`, `tender_docs`, `tender_doc_links`, `tender_audit_log`,
`tender_rd_codes`, `tender_rd_document_codes`, `vor_rd_sets`, `vor_requests`, `tender_proposal_files`,
`tender_bid_requests`, `tender_bid_supply_access`, `tender_estimate_items`, `tender_estimate_versions`, `tender_supply_*`,
`tender_vor_supply_rates`, `tender_work_rates`, `tender_work_rate_log`, `tender_work_position_notes`, `cost_plan_*`
(чтение), `counterparties` (чтение и добавление), `counterparty_audit_log`.

**Справочники** (только чтение): `objects`, `counterparties`, `counterparty_contacts`, `contacts`, `employee_directory`,
`departments`, `company_departments`, `app_settings`, `section_templates`, `public_open_tenders`, `cost_plan_economists`.

**Функции**: `tender_compare_proposals`, `tender_proposal_replace`, `tender_estimate_replace`, `bid_decide`,
`bid_supply_*`, `supply_*`, `list_sto_employees`, `list_supply_employees`.

Точный перечень — карта `server/osp-api/src/data/db-sections.json`: ключу доступно правило с разделом `tenders`,
`tenders_materials` или `vors`, а «любой сотрудник» — только чтение справочников из списка выше. Всё остальное (договоры,
задачи, заявки, пользователи, связь `s3_documents` в `select`) — `403`.

## Файлы: `POST /api/tenders-api/v1/files`

Владельцы: `owner_type: "tender"` (тендер или документ вкладки «Документы» — `tender_docs.id`) и `owner_type: "general"`
(заявка на ВОР — `vor_requests.id`). Тело — JSON, поле `action`:

| action | Поля | Ответ |
|---|---|---|
| `list` | `owner_type`, `owner_id`, `offset` | `{ files, offset, next_offset }` по 500; без `notes`, есть `has_notes` |
| `upload` | `owner_type`, `owner_id`, `file_name`, `operation_id` (UUID v7, он же будущий `id` файла), `size_bytes`, `mime_type`, `category`?, `sha256`? | `{ s3_key, presigned_url, expires_in }` |
| — | `PUT presigned_url` с телом файла, заголовки `Content-Type` и `Content-Length` — как заявлены | |
| `confirm` | те же поля, что у `upload` (+ `notes`, `folder_date`, `version_of`) | `{ document }` |
| `download` | `s3_key`, `file_name`?, `download: true`? | `{ presigned_url, expires_in }` |
| `rename` / `describe` | `document_id`, `file_name` / `notes` | |
| `delete` | `s3_key` | |

Повтор `upload`/`confirm` с тем же `operation_id` и тем же файлом безопасен (`already: true`). Предел файла — 100 МБ
(ВОР и РД — 300 МБ).

```bash
curl -H "X-API-Key: $OSP_KEY" -H "Content-Type: application/json" \
  -d '{"action":"list","owner_type":"tender","owner_id":"<uuid тендера>"}' \
  https://tender.su10.ru/api/tenders-api/v1/files
```
