-- ОТКАТ 20270422_doc_check_ai_analysis (только Яндекс).
-- Убирает закрытые таблицы «ИИ-анализа» заявок ДП/ДС (osp_private.doc_check_ai_*) и их функции. Заявки, их файлы, реестр, ключи API
-- и история не затрагиваются.
-- ОТКАЗЫВАЕТ, ничего не меняя, если хоть в одной из трёх таблиц есть строки: вердикты, комментарии и файлы не удаляются молча
-- (после удаления строки файла объект убирается из хранилища безвозвратно). Обычно откат базы и не нужен: OSP_DOC_CHECK_AI=0
-- убирает кнопку и останавливает программу на ПК, данные остаются. Для отката при данных сначала выгрузить объекты по ключам из
-- таблицы файлов, затем удалить строки под ответственностью владельца (DELETE FROM osp_private.doc_check_ai_analyses со служебным
-- пропуском — ключи уйдут в очередь уборки) и повторить откат.
-- Блокировки (ACCESS EXCLUSIVE) — сразу и в одном порядке: public.doc_check_requests, public.s3_documents, osp_private.api_keys,
-- затем таблицы анализа (удаление таблиц снимает внешние ключи и взяло бы их всё равно). Пока откат ждёт и идёт (до lock_timeout,
-- 10 с), заявки, файлы портала и поиск ключей API тоже ждут: запускать в тихое время. Занято дольше — откат прервётся по
-- lock_timeout, ничего не изменив.
-- Сборка osp-api работает и без таблиц: методы анализа отвечают 503. Откат базы не требует отката кода.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Запись этой миграции в osp_meta.schema_migrations откат НЕ
-- трогает (как у других откатов): для повторной выкладки удалить её отдельно:
--   delete from osp_meta.schema_migrations where name = '20270422_doc_check_ai_analysis';
-- Повтор безопасен: если таблиц уже нет, откат ничего не меняет.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $lock$
BEGIN
  IF to_regclass('osp_private.doc_check_ai_analyses') IS NOT NULL THEN
    LOCK TABLE public.doc_check_requests, public.s3_documents, osp_private.api_keys, osp_private.doc_check_ai_analyses,
      osp_private.doc_check_ai_analysis_files, osp_private.doc_check_ai_analysis_links IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$lock$;

DO $$
DECLARE
  v_table text;
  v_has boolean;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат «ИИ-анализа» требует служебного пропуска';
  END IF;
  FOREACH v_table IN ARRAY ARRAY['doc_check_ai_analyses', 'doc_check_ai_analysis_files', 'doc_check_ai_analysis_links'] LOOP
    IF to_regclass('osp_private.' || v_table) IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM osp_private.%I)', v_table) INTO v_has;
      IF v_has THEN
        RAISE EXCEPTION 'Откат запрещён: в osp_private.% есть строки; данные не удаляются', v_table;
      END IF;
    END IF;
  END LOOP;
END
$$;

-- Без CASCADE: зависимости не скрываем. Сначала функции, принимающие строку таблицы.
DO $typed$
BEGIN
  IF to_regclass('osp_private.doc_check_ai_analyses') IS NOT NULL THEN
    DROP FUNCTION IF EXISTS osp_private.doc_check_ai_gate(osp_private.doc_check_ai_analyses, boolean, uuid, uuid);
  END IF;
  IF to_regclass('osp_private.doc_check_ai_analysis_files') IS NOT NULL THEN
    DROP FUNCTION IF EXISTS osp_private.doc_check_ai_file_json(osp_private.doc_check_ai_analysis_files);
  END IF;
END
$typed$;
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_failure(uuid, uuid, text);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_result(uuid, uuid, text, uuid[], uuid[], uuid[]);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_file_save(uuid, uuid, uuid, text, text, bigint, text, text);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_file_begin(uuid, uuid, uuid, text, bigint, text);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_file_check(uuid, uuid, uuid, text, bigint, text);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_claim(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_queue(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_file(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_withdraw(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_request(uuid, text, integer);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_comment(uuid, text, integer);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_comment_apply(uuid, text, integer, uuid, text);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_state(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_job_request(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_lock(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_expire(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_drop_drafts(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_key(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_employee();
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_ts(timestamptz);
DROP TABLE IF EXISTS osp_private.doc_check_ai_analysis_links;
DROP TABLE IF EXISTS osp_private.doc_check_ai_analysis_files;
DROP TABLE IF EXISTS osp_private.doc_check_ai_analyses;
DROP FUNCTION IF EXISTS osp_private.doc_check_ai_cleanup();
COMMIT;
