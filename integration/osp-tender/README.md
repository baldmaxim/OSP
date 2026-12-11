# Контракт живых ВОР: копия стороны ОСП

Этап Э3, 2026-12-11. `contract-v1.md` (v1, ред. 4) и каталог `samples/` перенесены **байт в байт** из
`integration/osp-tender/` репозитория EstiMat, коммит
`1bc774a84a6db9a7f0717f1ce3162f2209d9870c`. Ред. 4 включает уточнения ОСП У1–У6 и поправки EstiMat 9–12;
не меняем эту копию отдельно от стороны EstiMat. Сверка файлов: `cd integration/osp-tender && sha256sum -c SHA256SUMS`.

Образцы сняты с настоящего обработчика на синтетическом посеве с заменёнными идентификаторами, без действующих ключей и
данных заказчиков. Способ съёмки и ограничения — в [исходном README образцов](samples/README.md).

Выжимка OpenAPI [1.32.0](../../tests/osp-api/fixtures/estimat-openapi-1.32.0.json) с операцией `getVorContent`
получена скриптом `scripts/estimat-openapi-digest.mjs` из `server/openapi.snapshot.json` EstiMat на том же коммите.
Последнее изменение исходного файла — `7e1310da97d3fee4939294e71297db6ce7208a61`.
SHA-256 исходного снимка — `122d169ec11da3b924d0f2a59d3c52ef59008ee87bb6589e10b1a1dfa027569f`.
SHA-256 выжимки — `57c6c536511b94f6865df17a968042d0a42b3edeb40b9480f68950134ab9d97c`.
Выжимка 1.18.0 и поддерживаемые прежним адаптером операции остаются без изменений.

В ОСП: [валидатор формы и коды отказов](../../server/osp-api/src/lib/estimatVorContract.js),
[контрактные тесты](../../tests/osp-api/estimat-vor-contract.test.mjs). Валидатор проверяет ответ 200 целиком, токены
только по формату; сам ответ остаётся внутренним. Токены, хэши строк и ETag не пересчитываем. Цены из настоящих ответов
не сохраняем и не публикуем на этом этапе.

Следующие шаги отдельно: чтение, ETag/304, опрос и снимки (Э5); обработчики Tender, их ответы и отказы из настоящих
обработчиков (У6, Э6). Этот перенос ни одного нового маршрута или права не включает.

Перегенерация выжимки с локальным снимком EstiMat (из корня ОСП):

```sh
node scripts/estimat-openapi-digest.mjs /путь/к/EstiMat/server/openapi.snapshot.json
ESTIMAT_OPENAPI_SNAPSHOT=/путь/к/EstiMat/server/openapi.snapshot.json node --test tests/osp-api/estimat-vor-contract.test.mjs
```
