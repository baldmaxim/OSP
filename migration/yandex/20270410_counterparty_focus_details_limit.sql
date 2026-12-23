-- «Контур.Фокус»: полный объём обеих выгрузок в расширенных сведениях (только база Яндекса; план .local/plan-focus-full-data-2026-12-23.md §2,
-- контракт потоков .local/focus-full-orch/contract-v2.md §1). Расширяет 20270405: меняется ТОЛЬКО предел размера в проверке формы
-- counterparties_focus_details_shape — 4 МиБ вместо 256 КиБ (тексты судебных дел карточки компании и поля реестра в ключе registry).
--
--   • Остальные условия проверки прежние: NULL либо объект с ключами version и reportDate (значение reportDate может быть JSON null:
--     сведения записаны только реестром, карточку компании не загружали). Размер — octet_length(focus_details::text).
--   • Колонок, триггеров, функций, прав и списка шлюза миграция не меняет: GUARD_CAPABILITY прежняя, очистка при смене ИНН и КПП и
--     исключение focus_details из журнала базы — из 20270405 (они действуют на всё значение, вместе с ключом registry).
--   • Данные не меняются: прежние значения проходят и новый предел. Повтор безопасен.
--   • Проверка 20270405 (п. 2) описывает прежний предел и после этой миграции не применяется: её читает только migrate.sh, сразу после
--     своей миграции. Проверка — 20270410_counterparty_focus_details_limit.check.sql, откат — migration/rollback.
-- Прежний образ API с новым пределом работает: записи версии 2 он читает без ошибок (но его детальный импорт сотрёт ключ registry).

ALTER TABLE public.counterparties DROP CONSTRAINT IF EXISTS counterparties_focus_details_shape;
ALTER TABLE public.counterparties ADD CONSTRAINT counterparties_focus_details_shape CHECK (
  focus_details IS NULL
  OR (jsonb_typeof(focus_details) = 'object'
      AND focus_details ? 'version'
      AND focus_details ? 'reportDate'
      AND octet_length(focus_details::text) <= 4194304)
);

COMMENT ON COLUMN public.counterparties.focus_details IS
  'Расширенные сведения Контур.Фокус (объект: version, reportDate карточки компании, её поля и ключ registry — поля выгрузки «Мои контрагенты» со своей датой); пишет только импорт osp-api; не больше 4 МиБ; очищается при смене ИНН или КПП; шлюз /api/db колонку не отдаёт';
