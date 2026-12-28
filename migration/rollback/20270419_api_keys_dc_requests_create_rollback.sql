-- ОТКАТ 20270419_api_keys_dc_requests_create (только Яндекс).
-- До выпуска клиентских ключей «Заявки на ДС: только создание» возвращает состояние после 20270418 (все прежние семейства) и удаляет пустую
-- таблицу osp_private.dc_request_api_origins. После выпуска (даже если ключ отозван или удалён из списка) ОТКАЗЫВАЕТ: отпечаток ключа,
-- журнал его вызовов и связь заявок с ключом удалять нельзя. Для остановки API отозвать ключ, а миграцию оставить.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. После успешного отката
-- для повторной выкладки удалить запись этой миграции из osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE osp_private.api_keys, osp_private.api_key_calls IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_rows boolean := false;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат прав клиентского ключа «Заявки на ДС» требует служебного пропуска';
  END IF;
  IF to_regclass('osp_private.dc_request_api_origins') IS NOT NULL THEN
    LOCK TABLE osp_private.dc_request_api_origins IN ACCESS EXCLUSIVE MODE;
    SELECT EXISTS (SELECT 1 FROM osp_private.dc_request_api_origins) INTO v_rows;
  END IF;
  IF v_rows OR EXISTS (SELECT 1 FROM osp_private.api_keys WHERE scopes @> ARRAY['dc_requests_create']::text[])
     OR EXISTS (SELECT 1 FROM osp_private.api_key_calls WHERE resource LIKE 'dc\_requests\_create:%') THEN
    RAISE EXCEPTION 'Откат запрещён: существуют клиентский ключ «Заявки на ДС» (dc_requests_create), журнал его вызовов или созданные им заявки; данные не удаляются';
  END IF;
END
$$;

DROP TABLE IF EXISTS osp_private.dc_request_api_origins;

-- Состояние 20270418: все прежние семейства, без dc_requests_create.
CREATE OR REPLACE FUNCTION osp_private.api_key_scope_family_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cp constant text[] := ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import'];
BEGIN
  IF (OLD.scopes = ARRAY['estimat']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['estimat']::text[])
     OR (OLD.scopes = ARRAY['doc_review']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['doc_review']::text[])
     OR (OLD.scopes = ARRAY['tenders']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['tenders']::text[])
     OR (OLD.scopes = ARRAY['dc_requests']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['dc_requests']::text[])
     OR (cardinality(OLD.scopes) >= 1 AND OLD.scopes <@ v_cp) IS DISTINCT FROM (cardinality(NEW.scopes) >= 1 AND NEW.scopes <@ v_cp) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'api_keys_scope_family',
      MESSAGE = 'Тип ключа API нельзя менять: отзовите прежний и выпустите новый';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE osp_private.api_keys DROP CONSTRAINT IF EXISTS api_keys_scopes_check;
ALTER TABLE osp_private.api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (
  (cardinality(scopes) >= 1 AND scopes <@ ARRAY['kp', 'supply', 'larix']::text[])
  OR (source = 'portal' AND scopes = ARRAY['estimat']::text[])
  OR (source = 'portal' AND scopes = ARRAY['doc_review']::text[])
  OR (source = 'portal' AND scopes = ARRAY['tenders']::text[])
  OR (source = 'portal' AND cardinality(scopes) >= 1
      AND scopes <@ ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']::text[])
  OR (source = 'portal' AND scopes = ARRAY['dc_requests']::text[])
);
COMMIT;
