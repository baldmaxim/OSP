# У6 — фактические ответы Tender, контракт v1 ред. 4

Эти файлы — **вывод настоящих HTTP-обработчиков ОСП** `registerEstimatIntegration` через Fastify `app.inject`; не примеры, написанные вручную. Отдельно от 16 исходных ответов EstiMat в `../samples/` (их контрольные суммы не менялись). Все данные, учётки, заголовки и имена синтетические; реальные ключи или адреса не использовались. В запросах значение ключа заменено заполнителем.

- `get-bound`, `get-bound-divisions`, `get-not-bound`, `get-disabled`, `post-created`, `post-replaced`, `post-replay-created`, `post-replay-replaced`, `post-refusal-replace_confirmation_required`, `post-refusal-target_version_conflict` (10 обменов): одноразовый PostgreSQL 17, настоящие миграции 20270319–23 (для `get-bound-divisions` ещё 20270417), закрытые функции, сопоставление заранее созданной Keycloak-связи и реальный поиск хэша ключа. EstiMat заменён локальным HTTP-сервером с синтетическими DTO, форма на основе исходного `content-200-regular.json`. Успехи — из фактического COMMIT; повтор возвращает сохранённое тело и код 201 или 200. Два отказа сняты с фактически занятого слота (валидный targetVorId и актуальная либо устаревшая версия). Проверка охвата и настоящий актор выполняются SQL. UUID созданных слотов/связей генерирует обычный серверный `randomUUID()` (при новом воспроизведении значения и соответствующие суммы меняются).
- Остальные `get-refusal-*` и `post-refusal-*` (25 обменов): реальные HTTP-конверты остальных согласованных кодов; контролируемые синтетические границы SQL и настоящие ответы EstiMat ред. 4 (подставной fetch). Стражи access, проверка заголовков и Zod, сопоставление identity, адаптер content/expectedToken, типы отказов и ограничители — действительный код, без ручного формирования конвертов. Отказы SQL детерминированы заглушкой ядра; сами транзакции/права отдельно проверяются настоящим PostgreSQL в `estimat-integration-store.test.mjs`.

`get-bound-divisions` (24.12.2026) — список после миграции 20270417: справочник `divisions` и `division` у тендеров (два кода и `null`). `get-bound`, `get-not-bound` и `get-disabled` сняты без неё и оставлены байт в байт — так отвечает новый сервер на прежней базе, без `divisions` и `division`.

## Воспроизведение

Из корня ОСП, Node.js 24+, установленные зависимости проекта и службы, PG17 одноразовый Docker fixture (или локальный тестовый PG по правилам `tests/psdc/lib/pg.mjs`):

```sh
UPDATE_ESTIMAT_TENDER_SAMPLES=1 node --test --test-concurrency=1 tests/osp-api/estimat-inbound-routes.test.mjs
UPDATE_ESTIMAT_TENDER_SAMPLES=1 PG_TEST_MODE=docker node --test --test-concurrency=1 tests/osp-api/estimat-integration-store.test.mjs
(cd integration/osp-tender/tender-samples && LC_ALL=C sha256sum *.json > SHA256SUMS)
node --test tests/osp-api/estimat-tender-samples.test.mjs
```

Генератор — `tests/osp-api/lib/estimat-tender-samples.mjs`. Зафиксированный набор содержит запрос (без значения ключа), фактический HTTP-статус, `X-Correlation-Id`, применимый `Retry-After` и тело. `SHA256SUMS` фиксирует именно опубликованные ниже синтетические обмены; проверка формы и полноты автономна, без доступа к EstiMat. Контракт — `../contract-v1.md` ред. 4, происхождение исходных образцов и выжимки см. `../README.md`.
