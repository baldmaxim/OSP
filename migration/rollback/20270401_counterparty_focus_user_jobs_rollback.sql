-- ОТКАТ 20270401_counterparty_focus_user_jobs (только Яндекс).
-- Возвращает очередь заданий импорта «Контур.Фокус» к состоянию 20270330: единственный владелец — ключ API (api_key_id NOT NULL),
-- убираются поля сотрудника (user_id, owner_auth_source, owner_kc_issuer, owner_kc_subject, owner_access_grant), три ограничения
-- владельца и два индекса; функция журнала базы снова не называет задание импорта (версия 20270330).
-- ОТКАЗЫВАЕТ, ничего не меняя, если в очереди есть хоть одно задание сотрудника (в том числе завершённое, пока не истёк срок
-- хранения): данные не удаляются. Задания ключей API откат сохраняет. Подождать срока хранения (30 суток после завершения) или
-- дождаться их уборки воркером, не принимая новых: приём файлов сотрудников выключен переключателем OSP_FOCUS_USER_IMPORT.
-- Очередь блокируется на время проверки и отката (ACCESS EXCLUSIVE): постановка и воркер ждут конца транзакции.
-- Порядок: сначала этот откат, затем откат 20270330_counterparty_focus (тот не знает о полях сотрудника).
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Откат прежних сборок воркера и шлюза — отдельно: они не должны
-- обращаться к удалённым полям. После успешного отката для повторной выкладки удалить запись этой миграции из
-- osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $lock$
BEGIN
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL THEN
    LOCK TABLE osp_private.counterparty_focus_import_jobs IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$lock$;

DO $$
DECLARE
  v_has boolean;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат заданий сотрудников Контур.Фокус требует служебного пропуска';
  END IF;
  -- Столбца может не быть, если прежний запуск отката уже его убрал: тогда и заданий сотрудников нет.
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = to_regclass('osp_private.counterparty_focus_import_jobs') AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM osp_private.counterparty_focus_import_jobs WHERE user_id IS NOT NULL)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'Откат запрещён: в osp_private.counterparty_focus_import_jobs есть задания сотрудников; данные не удаляются (дождитесь срока хранения и уборки, не принимая новых)';
    END IF;
  END IF;
END
$$;

-- Журнал базы: функция — версия 20270330 (список исключённых столбцов из аргументов триггера, без ID задания импорта); привязка триггеров не
-- меняется. Заменяется ТОЛЬКО если сейчас стоит версия 20270401 (в теле есть _focus_import_job): после повторного запуска или после отката
-- 20270330 (он уже вернул функцию 20270121) тело 20270330 поверх прежнего ставить нельзя.
DO $audit$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('osp_private.data_audit_row()') AND p.prosrc LIKE '%_focus_import_job%') THEN
    EXECUTE $fn$
CREATE OR REPLACE FUNCTION osp_private.data_audit_row() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_changes jsonb;
  v_row uuid;
  v_skip text[] := ARRAY['updated_at', 'row_version'];
  v_hide text[] := CASE WHEN TG_NARGS > 0 THEN TG_ARGV ELSE ARRAY[]::text[] END;
  v_hidden text[];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(n.key, jsonb_build_array(o.value, n.value)) FILTER (WHERE NOT (n.key = ANY (v_hide))),
           array_agg(n.key ORDER BY n.key COLLATE "C") FILTER (WHERE n.key = ANY (v_hide))
      INTO v_changes, v_hidden
      FROM jsonb_each(to_jsonb(NEW)) n
      JOIN jsonb_each(to_jsonb(OLD)) o ON o.key = n.key
     WHERE n.value IS DISTINCT FROM o.value AND NOT (n.key = ANY (v_skip));
    v_row := NEW.id;
  ELSIF TG_OP = 'INSERT' THEN
    v_changes := to_jsonb(NEW) - v_hide;
    SELECT array_agg(h ORDER BY h COLLATE "C") INTO v_hidden FROM unnest(v_hide) h WHERE coalesce(jsonb_typeof(to_jsonb(NEW) -> h), 'null') <> 'null';
    v_row := NEW.id;
  ELSE
    v_changes := to_jsonb(OLD) - v_hide;
    SELECT array_agg(h ORDER BY h COLLATE "C") INTO v_hidden FROM unnest(v_hide) h WHERE coalesce(jsonb_typeof(to_jsonb(OLD) -> h), 'null') <> 'null';
    v_row := OLD.id;
  END IF;
  -- Исключённые столбцы — только именами, без значений.
  IF v_hidden IS NOT NULL THEN
    v_changes := coalesce(v_changes, '{}'::jsonb) || jsonb_build_object('_hidden_columns', to_jsonb(v_hidden));
  END IF;
  IF v_changes IS NULL THEN RETURN NULL; END IF;
  PERFORM osp_private.data_audit_write(TG_TABLE_NAME, v_row, TG_OP, auth.uid(),
                                       current_setting('application_name', true), v_changes);
  RETURN NULL;
END
$$;
    $fn$;
  END IF;
END
$audit$;

-- Ограничения, индексы и поля сотрудника (заданий сотрудников нет — проверено выше). Без CASCADE: зависимости не скрываем.
-- Внешний ключ на учётку уходит вместе со столбцом user_id.
ALTER TABLE IF EXISTS osp_private.counterparty_focus_import_jobs DROP CONSTRAINT IF EXISTS counterparty_focus_import_jobs_owner_fields_check;
ALTER TABLE IF EXISTS osp_private.counterparty_focus_import_jobs DROP CONSTRAINT IF EXISTS counterparty_focus_import_jobs_owner_source_check;
ALTER TABLE IF EXISTS osp_private.counterparty_focus_import_jobs DROP CONSTRAINT IF EXISTS counterparty_focus_import_jobs_owner_check;
DROP INDEX IF EXISTS osp_private.counterparty_focus_import_jobs_user_quota_idx;
DROP INDEX IF EXISTS osp_private.counterparty_focus_import_jobs_user_idem_idx;
ALTER TABLE IF EXISTS osp_private.counterparty_focus_import_jobs
  DROP COLUMN IF EXISTS owner_access_grant,
  DROP COLUMN IF EXISTS owner_kc_subject,
  DROP COLUMN IF EXISTS owner_kc_issuer,
  DROP COLUMN IF EXISTS owner_auth_source,
  DROP COLUMN IF EXISTS user_id;
ALTER TABLE IF EXISTS osp_private.counterparty_focus_import_jobs ALTER COLUMN api_key_id SET NOT NULL;
DO $comments$
BEGIN
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL THEN
    COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.api_key_id IS NULL;
    COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.idempotency_key IS 'Idempotency-Key запроса; уникален в пределах ключа API';
  END IF;
END
$comments$;
COMMIT;
