-- ОТКАТ 20270405_counterparty_focus_details (только Яндекс).
-- Возвращает состояние 20270401: триггер журнала таблицы контрагентов — снова с пятью исключёнными столбцами (без focus_details), функция
-- инвалидации при смене ИНН и КПП — версия 20270330 (без очистки focus_details), снимаются ограничение формы и колонка focus_details.
-- ОТКАЗЫВАЕТ, ничего не меняя, если хоть у одной карточки (в том числе удалённой) заполнено focus_details: данные не удаляются.
-- Расширенные сведения тогда сначала очищают сознательным отдельным UPDATE — под той же учёткой базы Яндекса и тем же служебным пропуском
-- (application_name = 'osp:internal', как в начале этого файла):
--   UPDATE public.counterparties SET focus_details = NULL WHERE focus_details IS NOT NULL;
-- Журнал базы запишет об этом только имя столбца (в списке скрытых столбцов), значения сведений в него не попадают. Реестровая выгрузка
-- focus_details не трогает и сведений не очищает; сам откат данные не стирает.
-- Таблица контрагентов блокируется на время проверки и отката (ACCESS EXCLUSIVE): запись карточек и воркер ждут конца транзакции.
-- Порядок: сначала откат 20270410 (20270410_counterparty_focus_details_limit_rollback.sql — предел размера той же колонки), затем этот откат,
-- после него откаты 20270401 → 20270331 → 20270330 (откат 20270330 отказывает, пока колонка focus_details есть: без
-- этого его возврат триггера журнала без аргументов открыл бы значения расширенных сведений в журнале базы).
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Откат прежних сборок шлюза и API — отдельно: они не должны
-- обращаться к удалённой колонке (прежний образ без возможности counterparty-focus-guard-2 колонку в protected не знает — пока она есть
-- в базе, его выкладывать нельзя). После успешного отката для повторной выкладки удалить из osp_meta.schema_migrations отдельно ОБЕ записи:
-- этой миграции и 20270410_counterparty_focus_details_limit (колонка удалена вместе с её проверкой, и без этого migrate не восстановит
-- предел 4 МиБ).
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE public.counterparties IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_has boolean := false;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат расширенных сведений Контур.Фокус требует служебного пропуска';
  END IF;
  -- Колонки может не быть, если прежний запуск отката её уже убрал: тогда и данных нет.
  IF EXISTS (SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = 'public.counterparties'::regclass AND a.attname = 'focus_details' AND a.attnum > 0 AND NOT a.attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.counterparties c WHERE c.focus_details IS NOT NULL)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'Откат запрещён: у карточек контрагентов (в том числе удалённых) есть расширенные сведения Контур.Фокус (focus_details); данные не удаляются';
    END IF;
  END IF;
END
$$;

-- Журнал базы: триггер контрагентов — с пятью аргументами (как в 20270330 и 20270401). Пересоздаётся ТОЛЬКО если сейчас он называет focus_details:
-- после повторного запуска или после отката 20270330 (он уже вернул триггер без аргументов) пять аргументов поверх прежнего ставить нельзя.
-- Функция data_audit_row() не меняется (версия 20270401 принимает любой список аргументов).
DO $audit$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger t
              WHERE t.tgrelid = 'public.counterparties'::regclass AND t.tgname = 'osp_data_audit' AND NOT t.tgisinternal
                AND pg_get_triggerdef(t.oid) LIKE '%focus_details%') THEN
    DROP TRIGGER osp_data_audit ON public.counterparties;
    CREATE TRIGGER osp_data_audit AFTER INSERT OR UPDATE OR DELETE ON public.counterparties
      FOR EACH ROW EXECUTE FUNCTION osp_private.data_audit_row('focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name');
  END IF;
END
$audit$;

-- Функция инвалидации — версия 20270330. Заменяется ТОЛЬКО если сейчас стоит версия 20270405 (в теле есть focus_details): после повторного
-- запуска или после отката 20270330 (функции уже нет) тело 20270330 ставить нельзя. Привязка триггера не меняется.
DO $inv$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('osp_private.counterparties_focus_invalidate()') AND p.prosrc LIKE '%focus_details%') THEN
    EXECUTE $fn$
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
  ELSIF upper(regexp_replace(coalesce(OLD.kpp, ''), v_ws, '', 'g')) IS DISTINCT FROM upper(regexp_replace(coalesce(NEW.kpp, ''), v_ws, '', 'g')) THEN
    NEW.focus_data := NULL;
    NEW.focus_report_date := NULL;
    NEW.focus_imported_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
    $fn$;
  END IF;
END
$inv$;

-- Ограничение формы и колонка (данных нет — проверено выше). Без CASCADE: зависимости не скрываем.
ALTER TABLE public.counterparties DROP CONSTRAINT IF EXISTS counterparties_focus_details_shape;
ALTER TABLE public.counterparties DROP COLUMN IF EXISTS focus_details;
COMMIT;
