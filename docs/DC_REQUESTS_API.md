# DC Requests API

HTTP API for the «Заявки на ДС» section (requests for contract amendments, `/dc-requests`) of `https://tender.su10.ru`.

Identifiers (tables, columns, enum values, error codes) are exact and case-sensitive. Russian strings are literal values or
portal labels; do not translate or normalize them. Schema state: migrations `20270427` and `20270428`.

## 1. Scope

| Operation | Available |
|---|---|
| Read requests, including soft-deleted ones | yes |
| Create and update requests, all writable columns | yes |
| Soft delete and restore | yes (`deleted_at`) |
| Permanent delete | no (`403`) |
| Read and append change history | yes |
| Update or delete history rows | no (`403`) |
| Read and post messages of the discussion «Обсуждение», with files | yes (sections 5.4, 6.8) |
| Update or delete messages and files already sent in a message | no (`403`) |
| Request files: list, upload, download, describe, rename, delete | yes |
| Read lookups: objects, counterparties, contacts, contracts (fixed column set) | yes |
| Write lookups; tenders, tasks, users, settings, other sections | no (`403`) |

The API key is a service credential with no user behind it. Consequences:

- Row-level rules do not apply: every row of the permitted tables is visible, including soft-deleted rows.
- Database checks that depend on the signed-in user do not run. The client must enforce the rules in section 6.
- The server does not write change history or authorship for `dc_requests`. The client writes both (section 6.6).
- `submission_by` and `submission_by_name` stay `null` after a change made with the key.
- Endpoints that resolve data through the current user return an empty list, not an error (section 5.3).

## 2. Connection

| Parameter | Value |
|---|---|
| Base URL | `https://tender.su10.ru` |
| Authentication | header `X-API-Key: <key>` |
| Not accepted | key in the query string (`?key=`); `X-API-Key` together with `Authorization` (`400`) |
| Data endpoint | `/api/db/<table>` (PostgREST syntax) |
| Files endpoint | `POST /api/dc-requests-api/v1/files` |
| Key check | `GET /api/dc-requests-api/v1/me` |
| Rate limit | 600 requests per minute per key |
| Concurrency | 8 simultaneous requests per key |
| Invalid key attempts | 60 per minute per IP address |
| Database statement timeout | 120 s; use a client timeout of at least 130 s |
| Encoding | JSON, UTF-8; dates `YYYY-MM-DD`; timestamps ISO 8601 with offset; identifiers are UUIDs |

Key check:

```bash
curl -sS -H "X-API-Key: $OSP_DC_REQUESTS_KEY" https://tender.su10.ru/api/dc-requests-api/v1/me
```

```json
{
  "key": { "name": "…", "prefix": "osp_…", "expiresOn": "2027-12-31" },
  "sections": ["dc_requests"],
  "data": "…",
  "files": "/api/dc-requests-api/v1/files"
}
```

Key issuance: portal administrator, «Администрирование» → «Доступ к API» → «Выпустить ключ» → «Заявки на ДС: полный доступ
(служебный ключ)». The key is displayed once. Store it in a secret store. Do not log it and do not place it in URLs.

## 3. Errors and retries

Response formats:

- `/api/db/*`: `{"code": "…", "message": "…", "details": null, "hint": null}`
- `/api/dc-requests-api/v1/*`: `{"error": "…", "code": "OSP_…"}`; `code` may be absent on `400`, `403` and `404`.

Branch on the HTTP status and `code`, never on `message` or `error` text.

| HTTP | `code` | Meaning | Action |
|---|---|---|---|
| 400 | `OSP_API_KEY_AUTH` | `X-API-Key` and `Authorization` sent together | remove `Authorization` |
| 400 | `PGRST100` | query string cannot be parsed (section 4.4) | fix the request |
| 400 | `PGRST102` | malformed JSON body or NUL in a field name | fix the request |
| 400 | `42703`, `PGRST204` | unknown column | fix the request |
| 400 | `22P02` | value does not match the column type | fix the data |
| 400 | `23502` | required column is missing (`object_id`) | fix the data |
| 400 | `23514` | CHECK violation: unknown enum value, text too long, name without user ID | fix the data |
| 400 | `428C9` | attempt to set `request_number` | remove the column |
| 401 | `OSP_API_KEY_MISSING`, `OSP_API_KEY_INVALID`, `OSP_API_KEY_REVOKED`, `OSP_API_KEY_EXPIRED` | key problem | stop; a new key is required |
| 403 | `OSP_API_KEY_SCOPE` | key of another type | stop; a «Заявки на ДС» key is required |
| 403 | `42501` | table, operation, column or embed is not permitted | do not retry |
| 409 | `23503` | referenced row does not exist | fix the reference |
| 409 | `23505` | duplicate `id`; or a file is already attached to a message (section 6.8) | the row already exists (section 6.7) |
| 409 | `OSP_NOT_UPLOADED`, `OSP_SIZE_MISMATCH` | file: `confirm` without a completed `PUT`, or size differs | upload again |
| 409 | `OSP_KEY_REUSE` | file: `operation_id` was used for a different file | use a new `operation_id` |
| 413 | `OSP_FILE_TOO_LARGE` | file exceeds 100 MB | do not retry |
| 429 | `OSP_RATE_LIMIT` | rate or concurrency limit | wait for `Retry-After`, retry any method |
| 429 | `OSP_UPLOADS_PENDING` | too many unfinished uploads (section 7.2) | finish them, wait for `Retry-After` |
| 503 | `OSP_UNAVAILABLE`, `OSP_READONLY` | rejected before the database was reached | wait for `Retry-After`, retry any method |
| 503, 504 | `PGRST000`–`PGRST003` | data service did not answer; **a write may have been executed** | `GET`: retry with backoff; write: verify by reading first |

Any other `5xx`, a dropped connection or a client timeout has the same meaning as `PGRST000`: a write has an unknown outcome.
If `Retry-After` is absent, use exponential backoff from 5 to 60 s.

## 4. Data endpoint

### 4.1. Operations

| Operation | Request |
|---|---|
| Read | `GET /api/db/<table>` with the parameters `select`, filters, `order`, `limit`, `offset` |
| Create | `POST /api/db/<table>` with a JSON object or array |
| Update | `PATCH /api/db/<table>?id=eq.<uuid>` with the changed columns only |

- Send `Content-Type: application/json` with a body.
- `Prefer: return=representation` returns the affected rows as an array. Without it a successful write has an empty body.
- **`PATCH` without a filter updates every row of the table.** Always send `id=eq.<uuid>`.
- `PATCH` whose filter matches no rows is successful: `200` with `[]` (or `204`). Request the representation and check that
  exactly one row was returned.

### 4.2. Query syntax

| Purpose | Syntax |
|---|---|
| Columns and embedded rows | `select=id,ds_number,objects(id,name)` |
| Embed with alias and explicit foreign key | `responsible:contacts!responsible_contact_id(id,full_name)` |
| Equal, not equal | `status=eq.in_work`, `status=neq.completed` |
| List | `id=in.(<uuid>,<uuid>)`, 100–200 values per request |
| Null | `deleted_at=is.null`, `deleted_at=not.is.null` |
| Range | `created_at=gte.2026-01-01`, `amount_after=gt.0` |
| Case-insensitive search | `works_description=ilike.*фасад*` |
| Disjunction | `or=(contract_id.is.null,amendment_id.is.null)` |
| Order | `order=created_at.desc,id.asc` |

### 4.3. Pagination

A response contains at most **1000 rows**, even with a larger `limit`. Iterate with `limit` and `offset`, use a stable order
that ends with `id`, and stop when a page has fewer rows than `limit`. `Prefer: count=exact` returns the total in
`Content-Range: 0-999/12345`.

### 4.4. Restrictions

- Percent-encode all filter values. A raw `;` or `#` in the query string is rejected with `400`; encoded `%3B` and `%23` are
  accepted. Encode `+` in timestamp offsets as `%2B`.
- A NUL byte (`%00`) is rejected anywhere. A backslash is rejected in parameter names, `order`, `columns`, `on_conflict`.
- `select` must not contain empty elements (`,id`, `id,,status`, `id,`). A parameter without `=` is rejected.
- At most 200 query parameters and 100 embeds per request.

## 5. Data model

### 5.1. `dc_requests`

Permitted: `GET`, `POST`, `PATCH`.

**Identity and links**

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | generated if omitted; may be supplied by the client (section 6.7) |
| `request_number` | integer | portal request number «№ заявки»; assigned by the database, never send it |
| `object_id` | uuid → `objects.id` | **required** |
| `counterparty_id` | uuid → `counterparties.id` | contractor |
| `contract_id` | uuid → `contracts.id` | main contract, a row with `record_type = 'dp'` |
| `amendment_id` | uuid → `contracts.id` | amendment that includes this request; belongs to `contract_id` |

**Content**

| Column | Type | Notes |
|---|---|---|
| `ds_number` | varchar(100) | amendment number «№ ДС», free text |
| `works_description` | text | «Описание ДС» |
| `ds_type` | enum, nullable | `psdc_change` «Изменение ПСДЦ», `extra_in_contract` «Доп. работы по текущему договору», `extra_out_contract` «Доп. работы вне договора», `tender_ds` «ДС по тендеру» |
| `material_type` | enum, nullable | `tolling`, `realization` |
| `division` | enum, nullable | `monolith` «Монолит», `nvf_spk` «НВФ/СПК», `general` «Общестроительные работы», `hvac_water` «ОВиВК», `electrical` «ЭОМ/СС», `finishing` «Отделка» |
| `expected_approval_date` | date | «Срок согласования». Accepted and stored; the portal does not show it |
| `folder_path` | text | path to the working folder, free text |
| `notes` | text, ≤ 5000 | «Примечание». The portal shows it only as a message in the discussion (section 5.4) |

**Amounts**: `numeric(14,2)`, RUB including 22% VAT, nullable, may be negative.

| Column | Label |
|---|---|
| `amount_before` | «Было ПСДЦ» |
| `amount_contractor` | «ДС подрядчика» |
| `amount_after` | «Согласовано ДС ОСП» |
| `vor_amount_before` | «Было ВОР подрядчик» |
| `vor_amount_after` | «Стало ВОР ОСП» |

Differences are not stored; calculate them from the columns above. `null` means "not entered" and is not equal to `0`.

**Workflow**

| Column | Type | Notes |
|---|---|---|
| `status` | enum, default `contract_check` | `contract_check` «Проверка по договору», `check_result` «Итог проверки», `in_work` «В работе», `completed` «Завершено» |
| `check_status` | enum, default `not_checked` | `not_checked` «Не проверено», `matches` «Соответствует», `matches_with_remarks` «Соответствует с замечаниями», `not_matches` «Не соответствует» |
| `check_result_notes` | text | conclusion |
| `checked_by_name`, `checked_at` | text, timestamptz | author and time of the verdict; set by the client |
| `submission_check` | enum, default `not_checked` | «Статус ОКС»: `not_checked` «Не проверено», `submitted` «Подано заказчику», `accepted` «Принято в работу (будет подаваться)», `not_submitted` «Не будет подаваться», `incomplete` «Неполный комплект» |
| `submission_comment` | text, ≤ 2000 | explanation for `submission_check` |
| `submission_at`, `submission_by`, `submission_by_name` | read-only | maintained by the database; do not send |
| `sto_status` | enum, default `not_started` | «Статус СТО»: `not_started` «Не начат», `in_progress` «В работе», `completed` «Завершено», `not_required` «Не требуется» |

**Responsible persons**

| Columns | Role |
|---|---|
| `responsible_user_id`, `responsible_name` | responsible for the request |
| `responsible_contact_id` → `contacts.id` | the same role in older rows; used when `responsible_user_id` is `null` |
| `submission_resp_user_id`, `submission_resp_name` | responsible for «Статус ОКС» |
| `sto_user_id`, `sto_name` | responsible in the estimating department «СТО» |

`*_name` holds the full name at the time of assignment, ≤ 300 characters. A name without the matching `*_user_id` is rejected
with `23514`. Always write or clear both columns of a pair in one `PATCH`. For available user IDs see section 5.3.

**Service columns**

| Column | Type | Notes |
|---|---|---|
| `created_by_name` | text | author name; set by the client on creation |
| `created_at` | timestamptz | set by the database |
| `updated_at` | timestamptz | **not** updated automatically; send the current time with every `PATCH` |
| `deleted_at` | timestamptz | `null` for active requests; a timestamp for requests in «Удаленные» |
| `board_order_stage`, `board_order_sto`, `board_order_oks` | double precision, nullable | position of the card in its column on the portal board «Доска», grouped by `status`, `sto_status` and `submission_check`; a larger value is higher, `null` means ordered by `created_at`. Maintained by the portal; do not send (section 6.3) |

### 5.2. `dc_request_audit_log`

Permitted: `GET`, `POST`.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | generated if omitted |
| `dc_request_id` | uuid → `dc_requests.id` | |
| `event_type` | text | `created`, `status_changed`, `field_updated`, `soft_deleted`, `restored`. The database accepts any string; use only these values. `file_attached` (files sent in the discussion) is written by the database; do not send it |
| `field_name` | text, nullable | changed column |
| `old_value`, `new_value` | jsonb, nullable | raw values, see section 6.6 |
| `description` | text | text displayed in the portal, in Russian |
| `changed_by_name`, `changed_by_role` | text | set by the client |
| `changed_at` | timestamptz | set by the database |

### 5.3. Lookups (read-only)

| Table | Columns and notes |
|---|---|
| `objects` | construction sites: `id`, `name`, `address`, `status` |
| `counterparties` | `id`, `name`, `inn`, `kpp`, `status` (`active`, `inactive`, `blacklist`), `deleted_at`. The columns `focus_data`, `focus_details`, `focus_report_date`, `focus_imported_at`, `ogrn`, `full_name` are closed (`403`), also in filters and `order` |
| `counterparty_contacts` | `counterparty_id`, `full_name`, `position`, `phone`, `email` |
| `contacts` | `id`, `full_name`, `position`; target of `responsible_contact_id` |
| `contracts` | only `id`, `display_id`, `record_type`, `deleted_at`, `status`, `counterparty_id`, `object_id`, `contract_number`, `contract_date`, `parent_contract_id`, `root_contract_id`, `contract_amount`, `psdc_total`, `currency`, `work_name`. `select=*`, filters on any other column and the logical operators `or`, `and` return `403` |
| `contract_counterparties` | only `id`, `contract_id`, `counterparty_id`: additional parties of a contract. The same restrictions as for `contracts` |
| `dc_request_tasks` | legacy tasks of a request; no new rows are created |

`contracts` contains both main contracts (`record_type = 'dp'`) and amendments (any other `record_type`). An amendment points to
its main contract through `root_contract_id` or `parent_contract_id`.

**User IDs.** `employee_directory`, `rpc/responsible_candidates` and `rpc/list_sto_employees` answer `200` with an empty list for
this key. An empty list does not mean that there are no employees. User IDs for `responsible_user_id`,
`submission_resp_user_id` and `sto_user_id` are available from:

1. existing `dc_requests` rows, where the ID and the name are stored together;
2. the configuration of the integration, provided by the portal administrator.

```
GET /api/db/dc_requests?select=responsible_user_id,responsible_name&responsible_user_id=not.is.null&order=created_at.desc,id.asc
```

Never invent a user ID. The database does not verify that the user exists or has the required role.

### 5.4. `dc_request_comments`

Messages of the discussion «Обсуждение» in the request window. Permitted: `GET`, `POST`. Messages cannot be changed or deleted.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | generated if omitted; send a client-generated value (section 6.7) |
| `request_id` | uuid → `dc_requests.id` | **required** |
| `body` | text, ≤ 4000 | may be empty only if the message has files. The «Примечание» message (`is_note`) holds up to 5000 |
| `is_note` | boolean, read-only | `true` for the «Примечание» message that mirrors `dc_requests.notes`; at most one per request. Do not send it |
| `attachments` | jsonb array, ≤ 20 | on write: IDs of uploaded files, `["<uuid>"]`. The database replaces them with a snapshot: `id`, `file_name`, `mime_type`, `size_bytes`, `sha256`, `s3_key` |
| `author_name` | text | on write: name of the integration; the database always stores it with the prefix `API: `. For employees: full name at the time of the message |
| `author_user_id` | uuid, nullable | set by the database; `null` for messages posted with a key |
| `created_at` | timestamptz | set by the database |

Read marks belong to employees and are not available to a key: `rpc/dc_request_talk_state` and `rpc/dc_request_talk_mark` return
`403`. A message posted with a key is shown to every employee as unread.

**The «Примечание» message** (`is_note = true`) is written by the database only. A non-blank value of `dc_requests.notes`,
written on create or by `PATCH`, creates it or replaces its `body`, `author_name` and `created_at`; clearing `notes` keeps the
message with the previous text. `author_user_id` is always `null`. `author_name` is the employee who made the last change,
`API: внешняя программа` after a change made with a key (whatever the integration is called), or `null` if the author of an
older note is unknown; `created_at` is the time of the last change. For a note that existed before migration `20270427`, the
author and time come from its latest `notes` history row only if `new_value` of that row equals the note (outer whitespace
ignored); otherwise the author is `null` and the time is that of the row, or of the request creation if there is no row. A `POST` with `is_note = true` returns `403` `42501` with
the hint `dc_request_note_locked`. The message is counted among the messages but is never shown as unread. It is not returned
to employees bound to construction sites; the key receives it.

## 6. Operations and rules

The portal enforces the rules below in its interface. For a service key they are **not** enforced by the server.

### 6.1. Read the registry

```
GET /api/db/dc_requests?select=*,objects(id,name),counterparties(id,name),responsible:contacts!responsible_contact_id(id,full_name)&deleted_at=is.null&order=created_at.asc,id.asc&limit=1000&offset=0
```

- Active requests: `deleted_at=is.null`. Section «Удаленные»: `deleted_at=not.is.null`.
- Find a request by its portal number: `request_number=eq.<n>`. `ds_number` is not unique.
- Incremental synchronization by `updated_at` misses soft deletes and restores made in the portal, because they do not change
  `updated_at`. Also read `dc_request_audit_log` with `changed_at=gte.<time>`, and run a periodic full read.

### 6.2. Create a request

1. Resolve `object_id` and `counterparty_id` through the lookups. If a search returns zero or several candidates, do not guess.
2. Select the contract (section 6.4).
3. `POST /api/db/dc_requests` with `Prefer: return=representation`:

```json
{
  "id": "<client-generated uuid>",
  "object_id": "<uuid>",
  "counterparty_id": "<uuid>",
  "ds_number": "7",
  "works_description": "…",
  "ds_type": "extra_in_contract",
  "contract_id": "<uuid or null>",
  "amendment_id": null,
  "amount_before": 1200000.00,
  "status": "contract_check",
  "created_by_name": "API: <integration name>"
}
```

4. Append the `created` history row (section 6.6).

The initial `status` is always `contract_check`. Do not create requests in other statuses.

### 6.3. Change the status

Sequence: `contract_check` → `check_result` → `in_work` → `completed`. The database accepts any transition.

- A request must not leave `contract_check` without a verdict (`check_status` other than `not_checked`). Write the verdict and
  the new status in one `PATCH`:

```json
{
  "check_status": "matches_with_remarks",
  "check_result_notes": "…",
  "checked_by_name": "API: <integration name>",
  "checked_at": "2026-12-25T10:00:00Z",
  "status": "check_result",
  "updated_at": "2026-12-25T10:00:00Z"
}
```

- In the portal only an OSP lawyer or an administrator can take a request out of `contract_check`. Perform this transition only
  on the basis of a decision made by an authorized person.
- The verdict report is a file with the category `check_report` (section 7).
- A change of `status`, `sto_status` or `submission_check` puts the request at the top of its new column on the portal board
  in the «Свой порядок» mode. The database does this; do not send `board_order_*`, also not as part of a row read earlier.

### 6.4. Contract and amendment

Contract candidates for a request:

```
GET /api/db/contracts?select=id,contract_number,contract_date,object_id,counterparty_id&record_type=eq.dp&deleted_at=is.null&counterparty_id=eq.<uuid>&order=contract_date.desc,id.asc
```

Add contracts in which the counterparty is an additional party
(`contract_counterparties?select=contract_id&counterparty_id=eq.<uuid>`).

- Keep contracts whose `object_id` equals the object of the request or is `null`.
- Set `contract_id` automatically only if exactly one contract has the same `object_id`. Otherwise leave it `null` or obtain an
  explicit choice.
- `amendment_id` must refer to a row of `contracts` with `record_type` other than `dp`, `deleted_at` `null`, and
  `root_contract_id` or `parent_contract_id` equal to `contract_id`. Send both requests and merge the results by `id`:

```
GET /api/db/contracts?select=id,contract_number,contract_date,record_type&deleted_at=is.null&record_type=neq.dp&root_contract_id=eq.<contract_id>&order=contract_date.asc,id.asc
GET /api/db/contracts?select=id,contract_number,contract_date,record_type&deleted_at=is.null&record_type=neq.dp&parent_contract_id=eq.<contract_id>&order=contract_date.asc,id.asc
```

- Set `amendment_id` automatically only if exactly one amendment of the contract has the same number as `ds_number`. `ДС №5`,
  `ДС-5` and `5` are the same number; `5а` is a different number.
- When `contract_id` changes, write `amendment_id` in the same `PATCH`: the matching amendment of the new contract, or `null`.

The database verifies only that the referenced rows exist.

### 6.5. Other fields

- **`submission_check`**: provide `submission_comment` with every value except `not_checked`: letter number for `submitted`,
  submission date for `accepted`, reason for `not_submitted`, missing items for `incomplete`. In the portal these fields belong
  to «Отдел по удорожанию».
- **`notes`**: a single text shared by all users. Read the current value immediately before writing and append to it; do not
  replace text written by others. The portal shows it as the «Примечание» message of the discussion (section 5.4). Its history
  rows (`field_name = notes`) and that message are not shown to employees bound to construction sites.
- **Soft delete**: `PATCH` with `{"deleted_at": "<now>"}` and the filter `id=eq.<uuid>&deleted_at=is.null`. **Restore**:
  `{"deleted_at": null}`. Files and history are preserved.
- **Concurrent changes**: there is no locking. To detect a conflict, add the value read earlier to the filter, for example
  `id=eq.<uuid>&status=eq.contract_check`, and request the representation. An empty array means that the row has changed: read
  it again and re-evaluate.

### 6.6. Change history

Append one `dc_request_audit_log` row per changed field, after the successful write of the request. Do not append rows for
unchanged fields or for `board_order_*`.

| Event | `event_type` | `field_name` | `description` |
|---|---|---|---|
| Creation | `created` | `null` | `Заявка создана (№ ДС 7)`; without a number: `Заявка создана` |
| Status | `status_changed` | `status` | `Статус: Проверка по договору → В работе` |
| Any other field | `field_updated` | column name | `<label>: <old> → <new>` |
| Soft delete | `soft_deleted` | `null` | `Заявка перемещена в «Удаленные»` |
| Restore | `restored` | `null` | `Заявка восстановлена из «Удаленных»` |

`old_value` and `new_value` contain the raw column values: enum code, UUID, number, date, text or `null`. Exceptions:

- for `responsible_user_id`, `submission_resp_user_id` and `sto_user_id` they contain full names, not UUIDs;
- for `sto_status` they contain labels («Не начат», «В работе», «Завершено», «Не требуется»).

In `description` use labels and names instead of codes and UUIDs, `—` for an empty value, `DD.MM.YYYY` for dates, and
`1 200 000,00 ₽` for amounts.

Field labels:

| Column | Label | Column | Label |
|---|---|---|---|
| `object_id` | Объект | `check_status` | Итог проверки |
| `counterparty_id` | Контрагент | `check_result_notes` | Заключение по проверке |
| `ds_number` | № ДС | `ds_type` | Тип ДС |
| `works_description` | Описание ДС | `contract_id` | Договор |
| `responsible_contact_id`, `responsible_user_id` | Ответственный | `amendment_id` | Занесена в ДС |
| `folder_path` | Путь к папке | `division` | Подразделение |
| `expected_approval_date` | Срок согласования | `submission_check` | Статус ОКС |
| `amount_before` | Было ПСДЦ | `submission_comment` | Комментарий к статусу ОКС |
| `amount_contractor` | ДС подрядчика | `submission_resp_user_id` | Ответственный за статус ОКС |
| `amount_after` | Согласовано ДС ОСП | `sto_status` | Статус СТО |
| `vor_amount_before` | Было ВОР подрядчик | `sto_user_id` | Ответственный СТО |
| `vor_amount_after` | Стало ВОР ОСП | `notes` | Примечание |
| `material_type` | Материал | | |

Set `changed_by_name` to `API: <integration name>` and `changed_by_role` to `api` in every row.

Read the history: `GET /api/db/dc_request_audit_log?select=*&dc_request_id=eq.<uuid>&order=changed_at.desc,id.asc`.

### 6.7. Idempotency

| Operation | Method |
|---|---|
| Create a request or a history row | Generate `id` on the client, store it before sending, and repeat with the same `id`. `409 23505` means that the first attempt succeeded |
| Update a request | After an unknown outcome read the row. Repeat only if the change is absent |
| Upload a file | Repeat with the same `operation_id` (section 7) |

A `POST` without a client-generated `id` is not idempotent: a blind retry creates a second request.

### 6.8. Discussion

Unlike the rules above, the rules of this section are enforced by the database.

Read: `GET /api/db/dc_request_comments?select=*&request_id=eq.<uuid>&order=created_at.asc,id.asc`.

Post a message: `POST /api/db/dc_request_comments`:

```json
{
  "id": "<client-generated uuid>",
  "request_id": "<uuid>",
  "body": "…",
  "attachments": ["<id of an uploaded file>"],
  "author_name": "<integration name>"
}
```

- Upload the files first, with the category `dc_request_chat` (section 7). Omit `attachments` for a message without files.
- A file can be attached only if it belongs to the same request, has the category `dc_request_chat`, was uploaded with a key and
  has not been sent yet. Errors: `403` `42501` (another request, category or author), `409` `23505` with the hint
  `dc_request_chat_file_posted` (already sent), `409` `23503` (no such file).
- After sending, the file cannot be renamed, described or deleted. An employee can move it to another section of «Документы»: its
  `category` changes, the message keeps it, and it still cannot be deleted (`403`). An unsent file can be deleted with the action `delete`.
- Requests in «Удаленные» are read-only: `403` `42501` with the hint `dc_request_deleted`.
- For a message with files the database writes one history row `file_attached`: `new_value` is
  `{ "category": "dc_request_chat", "comment_id": …, "count": … }`, without file names. Do not write it yourself.

## 7. Files

`POST /api/dc-requests-api/v1/files`, JSON body with the field `action`. The owner of a file is always
`"owner_type": "dc_request"` with `"owner_id": "<dc_requests.id>"`.

| `category` | Portal section |
|---|---|
| omitted | «Документы» |
| `check_report` | «Отчёт по документам» |
| `final` | «Итоговые документы» |
| `dc_request_chat` | file of a message in «Обсуждение» (section 6.8); after sending also «Документы» → «Из обсуждения» |
| `dc_request_chat_moved` | «Документы» → «Из обсуждения»: a section file that an employee moved there; no message has it. Set by the portal only |

Do not use other category values: the server accepts them, but the portal shows such files under «Документы».

### 7.1. Actions

| `action` | Fields | Response |
|---|---|---|
| `list` | `owner_type`, `owner_id`, `offset` (optional) | `{"files": [...], "offset": 0, "next_offset": null}`, up to 500 files per page |
| `upload` | `operation_id`, `owner_type`, `owner_id`, `file_name`, `mime_type`, `size_bytes`; optional `category`, `sha256` (hex) | `{"s3_key", "presigned_url", "expires_in"}` or `{"already": true, "document"}` |
| `confirm` | the same fields as `upload`; optional `notes` | `{"document"}` or `{"already": true, "document"}` |
| `download` | `s3_key`; optional `file_name`, `download: true` | `{"presigned_url", "expires_in"}` |
| `describe` | `s3_key`, `notes` (≤ 500 characters; empty string clears) | `{"document"}` |
| `rename` | `s3_key`, `file_name` | `{"document"}` |
| `delete` | `s3_key` | `{"ok": true}`; repeated call: `"already": true` |

Fields of a file: `id`, `s3_key`, `file_name`, `mime_type`, `size_bytes`, `doc_category`, `uploaded_by_name`, `created_at`. In
`list` the text of the description is replaced with the flag `has_notes`; `uploaded_by_name` is `API: <key name>` for files
uploaded with the key.

`rename` keeps the file extension unchanged; the name is at most 255 characters and must not contain `\ / : * ? " < > |`.
`delete` is permanent.

### 7.2. Upload sequence

1. Generate `operation_id`: a UUID **version 7**. It becomes the `id` of the file.
2. Call `upload`. If the response contains `already: true`, the file is already stored; stop here.
3. `PUT` the content to `presigned_url` within 15 minutes. Send `Content-Type` equal to `mime_type` and `Content-Length` equal to
   `size_bytes`: both are part of the signature. Do not send `X-API-Key` to the storage host.
4. Call `confirm` with the same fields. Before `confirm` the file does not exist in the portal; an unconfirmed object is removed
   after about one hour.

Limits: 100 MB per file; 20 unfinished uploads and 2 GB of declared size per key within one hour.

Repeat any step with the same `operation_id` and the same file attributes. Download links are valid for one hour and need no
authentication: do not store or publish them.

## 8. Reference client (Python 3.9+, `requests`)

```python
import os
import secrets
import time
import uuid
from datetime import datetime, timezone

import requests

BASE = os.environ.get("OSP_BASE_URL", "https://tender.su10.ru")
ACTOR = "API: Integration"
NOT_EXECUTED = {"OSP_UNAVAILABLE", "OSP_READONLY"}

session = requests.Session()
session.headers["X-API-Key"] = os.environ["OSP_DC_REQUESTS_KEY"]


class ApiError(RuntimeError):
    def __init__(self, status, code, body):
        super().__init__(f"HTTP {status} {code}: {body[:300]}")
        self.status, self.code = status, code


class UnknownOutcome(RuntimeError):
    """The write may have been executed. Verify by reading before repeating."""


def now():
    return datetime.now(timezone.utc).isoformat()


def uuid7():
    value = (time.time_ns() // 1_000_000) << 80 | secrets.randbits(80)
    value = value & ~(0xF << 76) | 0x7 << 76
    value = value & ~(0x3 << 62) | 0x2 << 62
    return str(uuid.UUID(int=value))


def call(method, path, *, params=None, json=None, prefer=None, attempts=5):
    headers = {"Prefer": prefer} if prefer else {}
    for attempt in range(attempts):
        delay = min(60, 5 * 2 ** attempt)
        try:
            r = session.request(method, BASE + path, params=params, json=json, headers=headers, timeout=130)
        except requests.RequestException as exc:
            if method != "GET":
                raise UnknownOutcome(str(exc)) from exc
            time.sleep(delay)
            continue
        if r.ok:
            return r.json() if r.content else None
        try:
            code = r.json().get("code")
        except (ValueError, AttributeError):
            code = None
        if r.status_code == 429 or code in NOT_EXECUTED or (r.status_code >= 500 and method == "GET"):
            retry_after = r.headers.get("Retry-After", "")
            time.sleep(int(retry_after) if retry_after.isdigit() else delay)
            continue
        if r.status_code >= 500:
            raise UnknownOutcome(f"HTTP {r.status_code} {code}")
        raise ApiError(r.status_code, code, r.text)
    raise RuntimeError(f"{method} {path}: attempts exhausted")


def select_all(table, params):
    rows = []
    while True:
        page = call("GET", f"/api/db/{table}", params={**params, "limit": 1000, "offset": len(rows)})
        rows += page
        if len(page) < 1000:
            return rows


def insert(table, row):
    """Idempotent insert: the id is generated once and reused by every attempt."""
    row = {"id": str(uuid.uuid4()), **row}
    for _ in range(5):
        try:
            call("POST", f"/api/db/{table}", json=row)
            return row["id"]
        except ApiError as exc:
            if exc.code == "23505":
                return row["id"]
            raise
        except UnknownOutcome:
            time.sleep(5)
    raise UnknownOutcome(f"{table} {row['id']}")


def log(request_id, event_type, description, field=None, old=None, new=None):
    insert("dc_request_audit_log", {
        "dc_request_id": request_id, "event_type": event_type, "field_name": field, "old_value": old, "new_value": new,
        "description": description, "changed_by_name": ACTOR, "changed_by_role": "api",
    })


def create_request(object_id, counterparty_id, ds_number, works_description, **fields):
    request_id = insert("dc_requests", {
        "object_id": object_id, "counterparty_id": counterparty_id, "ds_number": ds_number,
        "works_description": works_description, "status": "contract_check", "created_by_name": ACTOR, **fields,
    })
    log(request_id, "created", f"Заявка создана (№ ДС {ds_number})" if ds_number else "Заявка создана")
    return request_id


STATUS = {"contract_check": "Проверка по договору", "check_result": "Итог проверки",
          "in_work": "В работе", "completed": "Завершено"}


def set_status(request_id, new_status):
    current = call("GET", "/api/db/dc_requests",
                   params={"select": "id,status,check_status", "id": f"eq.{request_id}", "deleted_at": "is.null"})
    if not current:
        raise LookupError(request_id)
    old_status = current[0]["status"]
    if old_status == new_status:
        return
    if old_status == "contract_check" and current[0]["check_status"] == "not_checked":
        raise ValueError("a verdict is required before leaving contract_check")
    changed = call("PATCH", "/api/db/dc_requests",
                   params={"id": f"eq.{request_id}", "status": f"eq.{old_status}", "select": "id,status"},
                   json={"status": new_status, "updated_at": now()}, prefer="return=representation")
    if len(changed) != 1:
        raise RuntimeError("the request was changed concurrently")
    log(request_id, "status_changed", f"Статус: {STATUS[old_status]} → {STATUS[new_status]}",
        "status", old_status, new_status)


def files(action, **fields):
    return call("POST", "/api/dc-requests-api/v1/files", json={"action": action, **fields})


def upload_file(request_id, path, mime_type, category=None):
    meta = {"operation_id": uuid7(), "owner_type": "dc_request", "owner_id": request_id,
            "file_name": os.path.basename(path), "mime_type": mime_type, "size_bytes": os.path.getsize(path)}
    if category:
        meta["category"] = category
    target = files("upload", **meta)
    if target.get("already"):
        return target["document"]
    with open(path, "rb") as body:
        requests.put(target["presigned_url"], data=body, timeout=600, headers={
            "Content-Type": mime_type, "Content-Length": str(meta["size_bytes"])}).raise_for_status()
    return files("confirm", **meta)["document"]
```

## 9. Conformance checklist

- [ ] The key is read from a secret store and sent only in `X-API-Key`; processing stops on `401` and on `403 OSP_API_KEY_SCOPE`.
- [ ] `429`, `OSP_UNAVAILABLE` and `OSP_READONLY` are retried after `Retry-After`; writes with an unknown outcome are verified by reading.
- [ ] Every `PATCH` has the filter `id=eq.<uuid>` and the result is checked for exactly one row.
- [ ] Every `PATCH` contains `updated_at`.
- [ ] Lists are read by pages of 1000 rows with an order ending in `id`; soft-deleted rows are filtered explicitly.
- [ ] New requests have `status = contract_check` and a client-generated `id`.
- [ ] A request does not leave `contract_check` without a verdict.
- [ ] `amendment_id` belongs to `contract_id`; both are updated together when the contract changes.
- [ ] `*_user_id` and `*_name` are written together; user IDs come from existing rows or configuration.
- [ ] `notes` is read immediately before it is changed.
- [ ] Every change is recorded in `dc_request_audit_log` with `changed_by_name` and `changed_by_role`.
- [ ] Files are uploaded with `upload` → `PUT` → `confirm` and a UUID v7 `operation_id`.
