-- ОТКАТ 20270331_api_keys_counterparties (только Яндекс).
-- До выпуска ключей «Контрагенты» возвращает состояние после 20270328 (расценки, EstiMat, выгрузка заявок, «Тендеры»). После выпуска
-- (даже если ключ отозван или удалён из списка) ОТКАЗЫВАЕТ: отпечаток ключа и журнал его вызовов удалять нельзя. Для остановки
-- внешнего API контрагентов отозвать ключи и выключить маршруты, а миграцию оставить.
-- Порядок: сначала этот откат, затем откат 20270330_counterparty_focus (тот откажет, пока здесь не возвращено прежнее состояние).
-- Запускать только по согласованию владельца под учёткой базы Яндекса. После успешного отката
-- для повторной выкладки удалить запись этой миграции из osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE osp_private.api_keys, osp_private.api_key_calls IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат прав ключа «Контрагенты» требует служебного пропуска';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.api_keys
              WHERE scopes && ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']::text[]) THEN
    RAISE EXCEPTION 'Откат запрещён: существуют метаданные ключей «Контрагенты» (в том числе отозванных и удалённых); данные не удаляются';
  END IF;
  IF EXISTS (SELECT 1 FROM osp_private.api_key_calls WHERE resource LIKE 'counterparties%') THEN
    RAISE EXCEPTION 'Откат запрещён: существует журнал вызовов API «Контрагенты» (counterparties…); данные не удаляются';
  END IF;
END
$$;

-- Состояние 20270328: расценки, ровно estimat, ровно doc_review или ровно tenders (ключи «Тендеры» остаются допустимыми).
CREATE OR REPLACE FUNCTION osp_private.api_key_scope_family_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.scopes = ARRAY['estimat']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['estimat']::text[])
     OR (OLD.scopes = ARRAY['doc_review']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['doc_review']::text[])
     OR (OLD.scopes = ARRAY['tenders']::text[]) IS DISTINCT FROM (NEW.scopes = ARRAY['tenders']::text[]) THEN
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
);
COMMIT;
