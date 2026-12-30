-- ОТКАТ 20270433_doc_check_main_contract (только Яндекс).
-- Убирает таблицу «заявка на ДС → основной договор» и её функции. Заявки, реестр, вердикты и файлы не затрагиваются. Строки таблицы
-- удаляются вместе с ней: это только указание, с каким договором запрошен анализ, и юрист задаёт его заново при следующем запросе.
-- Последствия: файлы выбранных договоров уходят из пакетов выгрузки, программа на ПК переносит их в «9. Редакции», у готовых
-- вердиктов по этим заявкам появляется «Документы изменились после анализа».
-- Сборка osp-api работает и без таблицы: договор — только из записи реестра, как до миграции. Откат базы не требует отката кода.
-- Блокировки — public.doc_check_requests и public.contracts (снимаются внешние ключи): запускать в тихое время; занято дольше 10 с —
-- откат прервётся, ничего не изменив. Только по согласованию владельца. Для повторной выкладки удалить запись о миграции отдельно:
--   delete from osp_meta.schema_migrations where name = '20270433_doc_check_main_contract';
-- Повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $lock$
BEGIN
  IF to_regclass('osp_private.doc_check_main_contracts') IS NOT NULL THEN
    LOCK TABLE public.doc_check_requests, public.contracts, osp_private.doc_check_main_contracts IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$lock$;
DROP FUNCTION IF EXISTS osp_private.doc_check_main_contract_release(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_main_contract_set(uuid, text, uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_main_contract_state(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_main_contract_rule(uuid);
DROP TABLE IF EXISTS osp_private.doc_check_main_contracts;
COMMIT;
