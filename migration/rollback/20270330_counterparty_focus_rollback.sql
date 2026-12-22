-- ОТКАТ 20270330_counterparty_focus (только Яндекс).
-- Возвращает состояние до миграции: журнал базы снова пишет всю строку контрагента (функция и триггер — ровно как в 20270121), убираются
-- триггер и функция инвалидации, ограничение согласованности, пять полей карточки, индекс списка и таблица заданий импорта.
-- ОТКАЗЫВАЕТ, ничего не меняя, если:
--   • хоть у одной карточки (в том числе удалённой) заполнено ogrn, full_name, focus_data, focus_report_date или focus_imported_at;
--   • в таблице заданий импорта есть хоть одна запись (в том числе завершённая);
--   • существует хоть один ключ API «Контрагенты» (включая отозванные и удалённые) или записи журнала вызовов таких ключей;
--   • ограничение ключей всё ещё допускает семейство «Контрагенты»: сначала откат 20270331_api_keys_counterparties;
--   • очередь заданий расширена миграцией 20270401_counterparty_focus_user_jobs (есть столбец user_id): сначала её откат, он вернёт
--     функцию журнала и схему очереди, на которые рассчитан этот откат.
--   • к карточкам добавлена колонка focus_details миграцией 20270405_counterparty_focus_details: сначала её откат (порядок 20270405 → 20270401
--     → 20270331 → 20270330). Иначе возврат триггера журнала без списка исключений открыл бы значения расширенных сведений в журнале базы.
-- Данные не удаляются. Для остановки импорта и внешнего API выключить воркер и маршруты, отозвать ключи, а миграцию оставить.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Откат прежних сборок шлюза и API — отдельно: они не
-- должны обращаться к удалённым полям. После успешного отката для повторной выкладки удалить запись этой миграции из
-- osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE public.counterparties, osp_private.api_keys, osp_private.api_key_calls IN ACCESS EXCLUSIVE MODE;
DO $lock$
BEGIN
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL THEN
    LOCK TABLE osp_private.counterparty_focus_import_jobs IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$lock$;

DO $$
DECLARE
  v_cols text[];
  v_has boolean;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат полей Контур.Фокус требует служебного пропуска';
  END IF;
  -- Порядок откатов 20270405 → 20270401 → 20270330: колонка focus_details есть только после 20270405; её откат возвращает журнал и функцию
  -- инвалидации к виду, на который рассчитан этот откат. Проверяется самым первым — по той же причине, что и user_id ниже.
  IF EXISTS (SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = 'public.counterparties'::regclass AND a.attname = 'focus_details' AND a.attnum > 0 AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'Откат запрещён: к карточкам добавлена колонка focus_details миграцией 20270405_counterparty_focus_details; сначала выполните её откат';
  END IF;
  -- Порядок откатов 20270401 → 20270330: столбец user_id (владелец-сотрудник) есть только у расширенной очереди. Проверяется первым, чтобы порядок
  -- называл себя раньше данных: при неверном порядке остальные отказы только отвлекают.
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = to_regclass('osp_private.counterparty_focus_import_jobs') AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'Откат запрещён: очередь заданий расширена миграцией 20270401_counterparty_focus_user_jobs (есть столбец user_id); сначала выполните её откат';
  END IF;
  -- Карточки (в том числе удалённые): поля могли быть уже убраны прежним запуском отката.
  SELECT array_agg(a.attname::text ORDER BY a.attname) INTO v_cols
    FROM pg_attribute a
   WHERE a.attrelid = 'public.counterparties'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname IN ('ogrn', 'full_name', 'focus_data', 'focus_report_date', 'focus_imported_at');
  IF v_cols IS NOT NULL THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.counterparties c WHERE %s)',
                   (SELECT string_agg(format('c.%I IS NOT NULL', x), ' OR ') FROM unnest(v_cols) x)) INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'Откат запрещён: у карточек контрагентов есть данные отчёта Контур.Фокус (ogrn, full_name, focus_*); данные не удаляются';
    END IF;
  END IF;
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM osp_private.counterparty_focus_import_jobs) THEN
    RAISE EXCEPTION 'Откат запрещён: в osp_private.counterparty_focus_import_jobs есть задания импорта; данные не удаляются';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.api_keys
              WHERE scopes && ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']::text[]) THEN
    RAISE EXCEPTION 'Откат запрещён: существуют метаданные ключей «Контрагенты» (в том числе отозванных и удалённых); данные не удаляются';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.api_key_calls WHERE resource LIKE 'counterparties%') THEN
    RAISE EXCEPTION 'Откат запрещён: существует журнал вызовов API «Контрагенты» (counterparties…); данные не удаляются';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint c
              WHERE c.conrelid = 'osp_private.api_keys'::regclass AND c.conname = 'api_keys_scopes_check'
                AND pg_get_constraintdef(c.oid) LIKE '%counterparties\_read%') THEN
    RAISE EXCEPTION 'Откат запрещён: ограничение прав ключей допускает семейство «Контрагенты»; сначала выполните откат 20270331_api_keys_counterparties';
  END IF;
END
$$;

-- Журнал базы: функция — ровно как в 20270121; триггер контрагентов — без списка исключений.
CREATE OR REPLACE FUNCTION osp_private.data_audit_row() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_changes jsonb;
  v_row uuid;
  v_skip text[] := ARRAY['updated_at', 'row_version'];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(n.key, jsonb_build_array(o.value, n.value)) INTO v_changes
      FROM jsonb_each(to_jsonb(NEW)) n
      JOIN jsonb_each(to_jsonb(OLD)) o ON o.key = n.key
     WHERE n.value IS DISTINCT FROM o.value AND NOT (n.key = ANY (v_skip));
    IF v_changes IS NULL THEN RETURN NULL; END IF;
    v_row := NEW.id;
  ELSIF TG_OP = 'INSERT' THEN
    v_changes := to_jsonb(NEW);
    v_row := NEW.id;
  ELSE
    v_changes := to_jsonb(OLD);
    v_row := OLD.id;
  END IF;
  PERFORM osp_private.data_audit_write(TG_TABLE_NAME, v_row, TG_OP, auth.uid(),
                                       current_setting('application_name', true), v_changes);
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS osp_data_audit ON public.counterparties;
CREATE TRIGGER osp_data_audit AFTER INSERT OR UPDATE OR DELETE ON public.counterparties
  FOR EACH ROW EXECUTE FUNCTION osp_private.data_audit_row();

-- Инвалидация, ограничение, индекс, поля, задания (данных в них нет — проверено выше). Без CASCADE: зависимости не скрываем.
DROP TRIGGER IF EXISTS counterparties_focus_invalidate ON public.counterparties;
DROP FUNCTION IF EXISTS osp_private.counterparties_focus_invalidate();
DROP INDEX IF EXISTS public.idx_counterparties_active_name_id;
ALTER TABLE public.counterparties DROP CONSTRAINT IF EXISTS counterparties_focus_consistent;
ALTER TABLE public.counterparties
  DROP COLUMN IF EXISTS focus_imported_at,
  DROP COLUMN IF EXISTS focus_report_date,
  DROP COLUMN IF EXISTS focus_data,
  DROP COLUMN IF EXISTS full_name,
  DROP COLUMN IF EXISTS ogrn;
DROP TABLE IF EXISTS osp_private.counterparty_focus_import_jobs;
COMMIT;
