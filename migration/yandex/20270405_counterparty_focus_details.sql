-- «Контур.Фокус»: расширенные сведения детальной выгрузки одной компании (только база Яндекса; план .local/plan-focus-company-import-2026-12-22.md,
-- ред. 2, §4 п. 1 и 5; контракт потоков .local/focus-details-contract-2026-12-22.md, §1). Расширяет схему 20270330 и 20270401.
--
--   1. Колонка public.counterparties.focus_details (jsonb, без значения по умолчанию) — расширенные сведения о компании из детальной
--      выгрузки («Сводка и история»): контакты, руководители, учредители, финансы по годам, арбитраж и др. Пишет её только импорт osp-api
--      (воркер Фокуса) тем же UPDATE, что и focus_data; реестровая выгрузка её не трогает. У существующих строк — NULL. Сведения живут со
--      своей датой (ключ reportDate внутри объекта), поэтому согласованности с focus_data (counterparties_focus_consistent) нет.
--      Форму проверяет сама база (counterparties_focus_details_shape): NULL либо объект с ключами version и reportDate, не больше 256 КиБ
--      текстом jsonb (octet_length(focus_details::text) — в этом виде jsonb длиннее компактной записи: после «:» и «,» стоит пробел).
--   2. Инвалидация. Триггер osp_private.counterparties_focus_invalidate() (20270330) очищает focus_details так же, как отчёт: смена ИНН
--      убирает отчёт, его даты, ogrn, full_name и focus_details; смена КПП — отчёт, его даты и focus_details. Остальная логика функции
--      (сравнение без пробельных символов, у КПП ещё и без учёта регистра) — дословно прежняя. Привязка триггера не меняется.
--   3. Журнал базы (osp_private.data_audit_log, 20270121). Функция osp_private.data_audit_row() (версия 20270401) не меняется — список
--      скрытых столбцов задан аргументами триггера. Триггер osp_data_audit таблицы counterparties пересоздаётся с шестью аргументами
--      (к пяти из 20270330 добавлен focus_details): в changes нет ни ключа, ни значения столбца, вместо них — имя в _hidden_columns,
--      как у остальных пяти. Журнал других таблиц и остальные столбцы — как прежде.
--   4. «Обмен справочников» (20270316) столбец не знает: список столбцов вида задан явно (osp_private.rx_spec), неизвестное поле строки —
--      ошибка строки. Отдельной правки не нужно.
--   5. Права. Выдач нет: колонка наследует права таблицы, как focus_data (20270330). Наружу через шлюз /api/db её не отдаёт и не принимает
--      server/osp-api/src/data/db-protected-columns.json (focus_details — в protected) — это решение шлюза, не базы. ВНИМАНИЕ: прежний образ
--      API (возможность counterparty-focus-guard) этой колонки в protected не знает и отдал бы её через select=focus_details и принял бы запись
--      в неё, поэтому миграция допустима только при образе с возможностью counterparty-focus-guard-2 (GUARD_CAPABILITY): образ раньше миграции,
--      затем deploy.sh require-capability counterparty-focus-guard-2 (проверка migrate в scripts/deploy-server.sh, deploy/docker/README.md).
-- Данные не меняются. Повтор безопасен. Проверка — 20270405_counterparty_focus_details.check.sql, откат — migration/rollback.

-- ── 1. Колонка и форма ───────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.counterparties ADD COLUMN IF NOT EXISTS focus_details jsonb;

COMMENT ON COLUMN public.counterparties.focus_details IS
  'Расширенные сведения Контур.Фокус из детальной выгрузки одной компании (объект версии 1: version, reportDate, контакты, руководители, учредители, финансы и др.); пишет только импорт osp-api; очищается при смене ИНН или КПП; шлюз /api/db колонку не отдаёт';

ALTER TABLE public.counterparties DROP CONSTRAINT IF EXISTS counterparties_focus_details_shape;
ALTER TABLE public.counterparties ADD CONSTRAINT counterparties_focus_details_shape CHECK (
  focus_details IS NULL
  OR (jsonb_typeof(focus_details) = 'object'
      AND focus_details ? 'version'
      AND focus_details ? 'reportDate'
      AND octet_length(focus_details::text) <= 262144)
);

-- ── 2. Инвалидация при смене ИНН и КПП ─────────────────────────────────────────────────────────────────────────────────────
-- Тело — версия 20270330 дословно; добавлено только NEW.focus_details := NULL в обеих ветках.
-- Пробельные символы — как \s в JavaScript клиента (в том числе U+00A0, U+202F, U+FEFF): \s самой базы неразрывные пробелы
-- не всегда считает. КПП сравнивается ещё и без учёта регистра (upper(): в КПП бывают латинские буквы; сверка воркера и вывод API
-- приводят КПП к верхнему регистру, и смена одного регистра отчёт не очищает). Пустое значение и NULL равны: пустой ИНН без отчёта
-- сравнивать не с чем.
-- ЛОВУШКА для записи отчёта (воркер): триггер срабатывает по значениям NEW, и если один UPDATE одновременно меняет ИНН или
-- КПП (по нормализованному значению) и пишет отчёт или расширенные сведения, то записанное он обнулит — как при правке карточки.
-- Отчёт и focus_details пишутся отдельным UPDATE, без смены ИНН и КПП в нём (смена идентификатора — до записи, не вместе с ней).
CREATE OR REPLACE FUNCTION osp_private.counterparties_focus_invalidate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ws constant text := '[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+';
BEGIN
  IF regexp_replace(coalesce(OLD.inn, ''), v_ws, '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.inn, ''), v_ws, '', 'g') THEN
    NEW.ogrn := NULL;
    NEW.full_name := NULL;
    NEW.focus_data := NULL;
    NEW.focus_report_date := NULL;
    NEW.focus_imported_at := NULL;
    NEW.focus_details := NULL;
  ELSIF upper(regexp_replace(coalesce(OLD.kpp, ''), v_ws, '', 'g')) IS DISTINCT FROM upper(regexp_replace(coalesce(NEW.kpp, ''), v_ws, '', 'g')) THEN
    NEW.focus_data := NULL;
    NEW.focus_report_date := NULL;
    NEW.focus_imported_at := NULL;
    NEW.focus_details := NULL;
  END IF;
  RETURN NEW;
END
$$;

-- Привязка триггера counterparties_focus_invalidate (BEFORE UPDATE OF inn, kpp) остаётся из 20270330: CREATE OR REPLACE её сохраняет.

-- ── 3. Журнал базы: ещё один скрытый столбец ───────────────────────────────────────────────────────────────────────────────
-- Функция data_audit_row() — версия 20270401 (список исключений из аргументов триггера, ID задания импорта): не меняется.
DROP TRIGGER IF EXISTS osp_data_audit ON public.counterparties;
CREATE TRIGGER osp_data_audit AFTER INSERT OR UPDATE OR DELETE ON public.counterparties
  FOR EACH ROW EXECUTE FUNCTION osp_private.data_audit_row('focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name', 'focus_details');
