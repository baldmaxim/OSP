-- Отдельный ключ интеграции EstiMat → ОСП (контракт v1 ред. 4, решение владельца 11.12.2026, В-доп.8).
-- Не расширяем существующие ключи расценок: либо прежний непустой набор прав, либо ровно estimat
-- у ключа, выпущенного в портале. Переход между типами — отзыв и выпуск нового ключа.
-- Входящие маршруты и выдача реального ключа на пилоте — отдельные этапы. Правила доступа закрытой
-- схемы и журнал не меняются. Повтор безопасен.
ALTER TABLE osp_private.api_keys DROP CONSTRAINT IF EXISTS api_keys_scopes_check;
ALTER TABLE osp_private.api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (
  (cardinality(scopes) >= 1 AND scopes <@ ARRAY['kp', 'supply', 'larix']::text[])
  OR (source = 'portal' AND scopes = ARRAY['estimat']::text[])
);

CREATE OR REPLACE FUNCTION osp_private.api_key_scope_family_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.scopes = ARRAY['estimat']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['estimat']::text[]) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'api_keys_scope_family',
      MESSAGE = 'Тип ключа API нельзя менять: отзовите прежний и выпустите новый';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS api_key_scope_family_guard ON osp_private.api_keys;
CREATE TRIGGER api_key_scope_family_guard BEFORE UPDATE OF scopes ON osp_private.api_keys
  FOR EACH ROW EXECUTE FUNCTION osp_private.api_key_scope_family_guard();
