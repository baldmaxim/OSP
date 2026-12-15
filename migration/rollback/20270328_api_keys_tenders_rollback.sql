-- ОТКАТ 20270328_api_keys_tenders (только Яндекс).
-- До выпуска ключей API «Тендеры» возвращает состояние после 20270327 (расценки, EstiMat, выгрузка заявок). После выпуска (даже
-- если ключ отозван или удалён из списка) ОТКАЗЫВАЕТ: отпечаток ключа и журнал его вызовов удалять нельзя. Для остановки API
-- «Тендеры» отозвать ключ, а миграцию оставить.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. После успешного отката
-- для повторной выкладки удалить запись этой миграции из osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE osp_private.api_keys, osp_private.api_key_calls IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат прав ключа API «Тендеры» требует служебного пропуска';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.api_keys WHERE scopes @> ARRAY['tenders']::text[])
     OR EXISTS (SELECT 1 FROM osp_private.api_key_calls WHERE resource = 'tenders' OR resource LIKE 'tenders:%') THEN
    RAISE EXCEPTION 'Откат запрещён: существуют метаданные ключа API «Тендеры» (tenders) или журнал его вызовов; данные не удаляются';
  END IF;
END
$$;

-- Состояние 20270327: расценки, ровно estimat или ровно doc_review.
CREATE OR REPLACE FUNCTION osp_private.api_key_scope_family_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.scopes = ARRAY['estimat']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['estimat']::text[])
     OR (OLD.scopes = ARRAY['doc_review']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['doc_review']::text[]) THEN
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
);
COMMIT;
