-- Отдельный ключ выгрузки заявок на проверку ДП/ДС для программы на ПК (раздел doc_review; ТЗ API выгрузки,
-- решение владельца 14.12.2026). Устроен как ключ EstiMat (20270320): своё семейство, не расширение ключей расценок.
-- Допустимы три вида прав: прежний непустой набор расценок, ровно estimat или ровно doc_review; последние два — только
-- у ключа, выпущенного в портале (ключ из RATES_API_KEYS их не получает). Смешивать виды нельзя, тип выданного ключа
-- не меняется: отзыв и выпуск нового. Маршруты выгрузки включаются отдельно. Правила доступа закрытой схемы и журнал
-- не меняются. Повтор безопасен.
ALTER TABLE osp_private.api_keys DROP CONSTRAINT IF EXISTS api_keys_scopes_check;
ALTER TABLE osp_private.api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (
  (cardinality(scopes) >= 1 AND scopes <@ ARRAY['kp', 'supply', 'larix']::text[])
  OR (source = 'portal' AND scopes = ARRAY['estimat']::text[])
  OR (source = 'portal' AND scopes = ARRAY['doc_review']::text[])
);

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

DROP TRIGGER IF EXISTS api_key_scope_family_guard ON osp_private.api_keys;
CREATE TRIGGER api_key_scope_family_guard BEFORE UPDATE OF scopes ON osp_private.api_keys
  FOR EACH ROW EXECUTE FUNCTION osp_private.api_key_scope_family_guard();
