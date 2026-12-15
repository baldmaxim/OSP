# Образцы `getVorContent` для Tender (ОСП)

Образцы ответов `GET /api/external/v1/vors/{vorId}/content` (операция `getVorContent`, внешний API EstiMat 1.32.0) — к
контракту [`../contract-v1.md`](../contract-v1.md), §2 (правка ОСП 11). На них сторона ОСП проверяет свой поддельный API
EstiMat.

## Формат файла

Один файл — один обмен:

```json
{
  "about": "что показывает образец — для человека, не часть API",
  "request":  { "method": "GET", "url": "/api/external/v1/vors/…/content", "headers": { "Authorization": "Bearer <…>" } },
  "response": { "status": 200, "headers": { "Content-Type": "…", "ETag": "…" }, "body": { "data": { … } } }
}
```

- `request.headers.Authorization` — описание ключа в угловых скобках, не значение: ключи в образцы не пишутся.
- `response.headers` — только значимые для контракта: `Content-Type`, `ETag`, `Cache-Control`, `Retry-After`,
  `WWW-Authenticate`. `Date`, `Content-Length` и сжатие не показаны.
- `response.body` — тело ответа целиком, как его отдал обработчик (за заменами ниже). У 304 тела нет — ключа `body` в файле
  нет.

## Что в каком файле

По пунктам просьбы ОСП (правка 11) и таблице отказов §2.4 контракта.

| Файл | Что показывает |
|---|---|
| `content-200-regular.json` | **Обычная ВОР.** Строка с **несколькими местами** (`locations` из двух записей — два корпуса, этажи 2–3 и 2), с расценкой (`rateId`, `printed.composition`), типом (`printed.typeName`) и шифрами РД вида работ (с датой версии и без, `latestDate: null`). **Материалы:** из справочника (`materialId` заполнен) и вне его (`materialId: null`), с расходом `qtyRatio` и заказчиком `acquirer` (`gc`, `contractor`, `null`). Строка с примечанием и файлом (`printed.notes`, `printed.files`). Строка кровли той же сметы — вне отбора ВОР, в ответ не попала. `removed: []`. |
| `content-200-removed.json` | **`removed` с `dropped` и `deleted`:** строка перенесена в раздел кровли — `dropped` (имя по смете сейчас); строка удалена из сметы — `deleted` (имя из снимка версии ВОР). |
| `content-200-archived.json` | **Архивная ВОР** (`archived: true`): состав отдаётся; новую связь и замену источника Tender отклоняет — 409 `source_archived` (§3.3). |
| `content-200-deletion-marked.json` | ВОР, помеченная «на удаление» (`deletionMarked: true`) — как архивная. |
| `content-304-not-modified.json` | Повтор с `If-None-Match` = `ETag` ответа из `content-200-regular.json`: 304 без тела. |
| `content-400-validation-failed.json` | `expectedToken` не вида `sha256:<64 знака в нижнем регистре>`. |
| `content-401-api-token-required.json` | Нет заголовка `Authorization`. |
| `content-401-api-token-invalid.json` | Ключ не найден или секрет не совпал. |
| `content-401-api-token-revoked.json` | Ключ отозван. |
| `content-401-api-token-expired.json` | Срок ключа истёк. |
| `content-403-insufficient-scope.json` | У роли владельца ключа нет `vor:read` и `estimates:read`. |
| `content-404-not-found.json` | ВОР нет; ВОР чужого объекта отвечает так же. |
| `content-409-vor-selection-unknown.json` | У ВОР нет сохранённого отбора — нужен человек (`recovery.strategy = escalate_to_human`). |
| `content-409-state-conflict.json` | `expectedToken` устарел: `details.reason = content_changed`, текущий токен — `details.contentToken` (он же `contentToken` из `content-200-regular.json`). |
| `content-429-rate-limited.json` | Исчерпана корзина `search` (60 вызовов в минуту на интеграцию): `Retry-After`, `details.bucket`. |
| `content-503-database-busy.json` | Ограничитель одновременности (общий с `GET /vors/{vorId}/live`) занят: `Retry-After`. |

Ответ 200 на вызов с совпавшим `expectedToken` — то же тело, что без него (`content-200-regular.json`), отдельного образца нет.

## Как сняты

С настоящего обработчика внешнего API EstiMat: база из всех миграций (PGlite), посев сцены, ВОР выгружены настоящим
маршрутом портала, ответы — вызовы обработчика ключом служебной учётки с ролью инженера-сметчика (так заведена учётка ОСП,
§2.1 контракта). Руками тела не пишутся.

- Пересъёмка — `npm run vor-content:samples` (`server/src/testing/vor-content-samples-cli.ts`, сбор —
  `server/src/testing/vor-content-samples.ts`).
- Контур EstiMat (`server/src/testing/data/vor-content-samples.test.ts`) снимает образцы заново на каждом прогоне и сверяет
  с этими файлами байт в байт; тела 200 проверяет по схеме `getVorContent` из `server/openapi.snapshot.json`, тела отказов —
  по общему конверту `{ error, message, failureClass, recovery, requestId, details? }`, токены — по формуле §2.3. Изменение
  ответа в EstiMat без пересъёмки образцов не проходит проверки.

## Что заменено при записи — это не поля API

Все id в образцах синтетические и не меняются между пересъёмками. Посев задаёт их сам (вид — первая цифра: `1…` объект,
`2…` корпус, `4…` раздел, `5…` вид работ, `6…` расценка, `7…` позиция справочника материалов, `8…` шифр РД, `9…` смета,
`a…` строка сметы, `b…` материал строки). Три значения создаёт сам EstiMat в момент вызова — они заменены:

| Поле | В образце | В бою |
|---|---|---|
| `vorId` (и в адресе запроса) | `d0000000-0000-4000-8000-00000000000N`, N — номер ВОР (`vorNo`) | UUID, созданный при выгрузке ВОР |
| `currentRevision.id` | `e0000000-0000-4000-8000-00000000000N` | UUID, созданный при выгрузке |
| `requestId` в теле отказа | `00000000-0000-4000-8000-000000000000` | свой случайный UUID на каждый запрос |

- `ETag` пересчитан по телу с заменёнными id тем же кодом EstiMat, которым он считается в бою (до замены тот же расчёт дал
  ETag настоящего ответа — это проверяется). Значение ETag для Tender непрозрачно: его только возвращают в `If-None-Match`.
- `contentToken` и `priceToken` от id ВОР и версии не зависят (§2.3) — замена их не трогает, токены верны.
- `currentRevision.createdAt` не заменялся: время версии задано в посеве.

## Чего в образцах нет

- `unitId` у строк и материалов — `null`: в посеве единицы не из справочника единиц. В бою — UUID справочника или `null`.
- Сжатие: стенд отвечает без `Content-Encoding`. В бою — gzip по `Accept-Encoding` (§2.1, §2.5).
- Размер: образцы малы; замер ВОР на 6000 строк — §6.1 контракта.
- Ключ отбора ВОР (`filtersKey` в формуле `contentToken`, §2.3) в ответ не входит: для Tender `contentToken` непрозрачен и
  сравнивается как строка.
