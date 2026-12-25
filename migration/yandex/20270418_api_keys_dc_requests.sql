-- Служебный ключ внешнего API «Заявки на ДС» (раздел dc_requests; решения владельца 25.12.2026): шлюз /api/db/* и файлы заявок по ключу в
-- заголовке X-API-Key, без учётки (server/osp-api/src/lib/dcRequestsApi.js). Устроен как ключ «Тендеры» (20270328): своё семейство, ровно
-- один раздел, только ключ, выпущенный в портале. Тип выданного ключа не меняется: отзыв и выпуск нового. Правила доступа закрытой схемы
-- и журнал вызовов не меняются. Повтор безопасен.
-- CHECK и триггерная функция пересоздаются со ВСЕМИ семействами: расценки, estimat, doc_review, tenders, «Контрагенты» (20270331) и новое.
-- Порядок прежних веток важен для проверок 20270320–20270331.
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

DROP TRIGGER IF EXISTS api_key_scope_family_guard ON osp_private.api_keys;
CREATE TRIGGER api_key_scope_family_guard BEFORE UPDATE OF scopes ON osp_private.api_keys
  FOR EACH ROW EXECUTE FUNCTION osp_private.api_key_scope_family_guard();
