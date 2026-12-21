-- Отдельное семейство ключей API «Контрагенты» (внешний API /api/counterparties/v1; этап 2 «Контур.Фокус», план ред. 4, §5).
-- Устроено как ключ выгрузки заявок (20270327): своё семейство, не расширение ключей расценок, EstiMat, выгрузки заявок и «Тендеры».
-- Допустимые виды прав теперь пять: прежний непустой набор расценок, ровно estimat, ровно doc_review, ровно tenders (20270328) и —
-- только у ключа, выпущенного в портале, — любое непустое подмножество трёх прав «Контрагентов»: counterparties_read (список и
-- карточка), counterparties_focus_read (отчёт Контур.Фокус), counterparties_focus_import (загрузка XLSX и ход задания). Семейства
-- не смешиваются: ключ из настроек сервера (source = 'env') права «Контрагентов» получить не может.
-- Набор прав внутри семейства менять можно (добавить или убрать право), семейство выданного ключа — нельзя: отзыв и выпуск нового.
-- Маршруты API включаются отдельно. Правила доступа закрытой схемы и журнал вызовов не меняются. Повтор безопасен.
-- Порядок веток в проверке важен для прежних проверок (20270320, 20270327, 20270328): расценки, estimat, doc_review, tenders — как были.
-- ПОРЯДОК ПРИМЕНЕНИЯ: migrate.sh применяет ожидающие файлы по имени, а CHECK и триггерная функция здесь пересоздаются литералами со
-- ВСЕМИ семействами на момент написания (расценки, estimat, doc_review, tenders, «Контрагенты»). Эта миграция применяется ПОСЛЕ
-- 20270328_api_keys_tenders и поэтому обязана включать её семейство `tenders`: иначе при уже выданных ключах «Тендеры» CHECK не
-- создастся и миграция откатится, а без таких ключей семейство тихо исчезнет из допустимых. Кто сливается следующим, обязан
-- пересобрать списки семейств в своём файле (или в новой миграции позже всех); сторожит это статический тест
-- tests/db/counterparty-focus-db.test.mjs: последний файл с api_keys_scopes_check содержит права всех прежних.
ALTER TABLE osp_private.api_keys DROP CONSTRAINT IF EXISTS api_keys_scopes_check;
ALTER TABLE osp_private.api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (
  (cardinality(scopes) >= 1 AND scopes <@ ARRAY['kp', 'supply', 'larix']::text[])
  OR (source = 'portal' AND scopes = ARRAY['estimat']::text[])
  OR (source = 'portal' AND scopes = ARRAY['doc_review']::text[])
  OR (source = 'portal' AND scopes = ARRAY['tenders']::text[])
  OR (source = 'portal' AND cardinality(scopes) >= 1
      AND scopes <@ ARRAY['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']::text[])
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
