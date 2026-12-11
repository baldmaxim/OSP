-- ОТКАТ 20270320_estimat_api_key_scope (только Яндекс).
-- До выпуска ключей EstiMat возвращает прежнее ограничение. После выпуска (даже если ключ
-- отозван или убран из списка) ОТКАЗЫВАЕТ: его отпечаток и журнал удалять нельзя. Для остановки
-- интеграции выключить ESTIMAT_INBOUND и отозвать ключ, а миграцию оставить.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. После успешного отката
-- для повторной выкладки удалить запись этой миграции из osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE osp_private.api_keys, osp_private.api_key_calls IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат прав ключа EstiMat требует служебного пропуска';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.api_keys WHERE scopes @> ARRAY['estimat']::text[])
     OR EXISTS (SELECT 1 FROM osp_private.api_key_calls WHERE resource = 'estimat') THEN
    RAISE EXCEPTION 'Откат запрещён: существуют метаданные ключа EstiMat или журнал; данные не удаляются';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS api_key_scope_family_guard ON osp_private.api_keys;
DROP FUNCTION IF EXISTS osp_private.api_key_scope_family_guard();
ALTER TABLE osp_private.api_keys DROP CONSTRAINT IF EXISTS api_keys_scopes_check;
ALTER TABLE osp_private.api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (
  cardinality(scopes) >= 1 AND scopes <@ ARRAY['kp', 'supply', 'larix']::text[]
);
COMMIT;
