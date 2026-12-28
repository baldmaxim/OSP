-- Клиентский ключ внешнего API «Заявки на ДС: только создание» (раздел dc_requests_create; решения владельца 28.12.2026): ключ создаёт
-- заявку и прикладывает к ней файлы, реестра, правки и удаления у него нет (server/osp-api/src/routes/dcRequestsCreate.js). Только база
-- Яндекса. Правила доступа к заявкам, договорам и файлам не меняются.
--
--   1. Семейство ключей: ровно один раздел, только ключ, выпущенный в портале; тип выданного ключа не меняется. CHECK и триггерная
--      функция пересоздаются со ВСЕМИ семействами: расценки, estimat, doc_review, tenders, «Контрагенты» (20270331), dc_requests
--      (20270418) и новое. Порядок прежних веток важен для проверок 20270320–20270418.
--   2. osp_private.dc_request_api_origins — какой ключ создал заявку: файл ключ прикладывает только к своей, а повтор запроса с тем же id
--      не создаёт вторую. Закрытая таблица: единственное правило — служебный пропуск; в список шлюза и карту разделов не входит.
-- Данные не меняются. Повтор безопасен. Проверка — .check.sql, откат — migration/rollback (после выпуска ключа отказывает).

-- ── 1. Семейство ключей ──────────────────────────────────────────────────────────────────────────────────
ALTER TABLE osp_private.api_keys DROP CONSTRAINT IF EXISTS api_keys_scopes_check;
ALTER TABLE osp_private.api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (
  (cardinality(scopes) >= 1 AND scopes <@ ARRAY['kp', 'supply', 'larix']::text[])
  OR (source = 'portal' AND scopes = ARRAY['estimat']::text[])
  OR (source = 'portal' AND scopes = ARRAY['doc_review']::text[])
  OR (source = 'portal' AND scopes = ARRAY['tenders']::text[])
  OR (source = 'portal' AND cardinality(scopes) >= 1
      AND scopes <@ ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']::text[])
  OR (source = 'portal' AND scopes = ARRAY['dc_requests']::text[])
  OR (source = 'portal' AND scopes = ARRAY['dc_requests_create']::text[])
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
     OR (OLD.scopes = ARRAY['dc_requests_create']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['dc_requests_create']::text[])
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

-- ── 2. Кто создал заявку по ключу ────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS osp_private.dc_request_api_origins (
  dc_request_id uuid PRIMARY KEY REFERENCES public.dc_requests(id) ON DELETE CASCADE,
  api_key_id uuid NOT NULL REFERENCES osp_private.api_keys(id) ON DELETE CASCADE,
  input_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dc_request_api_origins_hash_check CHECK (input_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX IF NOT EXISTS dc_request_api_origins_key_idx ON osp_private.dc_request_api_origins (api_key_id);
COMMENT ON TABLE osp_private.dc_request_api_origins IS
  'Заявки на ДС, созданные клиентским ключом API (dc_requests_create): чья заявка и отпечаток запроса; закрытая схема, только служебные операции osp-api';
COMMENT ON COLUMN osp_private.dc_request_api_origins.dc_request_id IS 'Заявка на ДС; запись уходит вместе с ней';
COMMENT ON COLUMN osp_private.dc_request_api_origins.api_key_id IS 'Ключ, создавший заявку: только он может приложить к ней файл';
COMMENT ON COLUMN osp_private.dc_request_api_origins.input_hash IS 'SHA-256 полей запроса: повтор с тем же id и теми же полями вторую заявку не создаёт';
COMMENT ON COLUMN osp_private.dc_request_api_origins.created_at IS 'Когда создана: от этого времени считается срок приёма файлов';

ALTER TABLE osp_private.dc_request_api_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.dc_request_api_origins FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.dc_request_api_origins;
CREATE POLICY osp_internal ON osp_private.dc_request_api_origins FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
REVOKE ALL ON TABLE osp_private.dc_request_api_origins FROM PUBLIC;
