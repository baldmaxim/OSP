-- ОТКАТ 20270411_doc_check_file_md (только Яндекс).
-- Убирает закрытую таблицу .md к PDF заявок ДП/ДС (osp_private.doc_check_file_md) и её функции osp_private.doc_check_md_*. Файлы
-- заявок, ключи API и история заявок не затрагиваются: записи истории с полем file_md остаются.
-- ОТКАЗЫВАЕТ, ничего не меняя, если в таблице есть хоть одна строка: распознанный текст не удаляется молча (после удаления строки
-- объект убирается из хранилища через час безвозвратно). Для отката сначала выгрузить объекты по ключам из таблицы, затем удалить
-- строки под ответственностью владельца (DELETE со служебным пропуском — ключи уйдут в очередь уборки) и повторить откат.
-- Блокировки (ACCESS EXCLUSIVE) — сразу и в одном порядке: public.s3_documents, osp_private.api_keys, затем таблица .md (удаление
-- таблицы снимает внешние ключи и взяло бы их всё равно). Пока откат ждёт и идёт (до lock_timeout, 10 с), чтение файлов портала и
-- поиск ключей API тоже ждут: запускать в тихое время. Занято дольше — откат прервётся по lock_timeout, ничего не изменив.
-- Новая сборка osp-api работает и без таблицы: пакет выгрузки отдаёт md: null, загрузка отвечает 503. Откат базы не требует отката
-- кода.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Запись этой миграции в osp_meta.schema_migrations откат НЕ
-- трогает (как у других откатов): для повторной выкладки удалить её отдельно:
--   delete from osp_meta.schema_migrations where name = '20270411_doc_check_file_md';
-- Повтор безопасен: если таблицы уже нет, откат ничего не меняет.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $lock$
BEGIN
  IF to_regclass('osp_private.doc_check_file_md') IS NOT NULL THEN
    LOCK TABLE public.s3_documents, osp_private.api_keys, osp_private.doc_check_file_md IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$lock$;

DO $$
DECLARE
  v_has boolean;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат .md заявок требует служебного пропуска';
  END IF;
  IF to_regclass('osp_private.doc_check_file_md') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM osp_private.doc_check_file_md)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'Откат запрещён: в osp_private.doc_check_file_md есть тексты .md; данные не удаляются';
    END IF;
  END IF;
END
$$;

-- Без CASCADE: зависимости не скрываем. Сначала функции — они принимают строку таблицы.
DROP FUNCTION IF EXISTS osp_private.doc_check_md_delete(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_md_save(uuid, uuid, text, bigint, text, text, uuid, boolean);
DROP FUNCTION IF EXISTS osp_private.doc_check_md_begin(uuid, text, bigint, text, uuid, boolean);
DROP FUNCTION IF EXISTS osp_private.doc_check_md_rows(uuid[]);
DROP FUNCTION IF EXISTS osp_private.doc_check_md_source(uuid, boolean);
DROP FUNCTION IF EXISTS osp_private.doc_check_md_actor(uuid);
DROP FUNCTION IF EXISTS osp_private.doc_check_md_is_pdf(text, text);
DO $typed$
BEGIN
  IF to_regclass('osp_private.doc_check_file_md') IS NOT NULL THEN
    DROP FUNCTION IF EXISTS osp_private.doc_check_md_history(uuid, text, text, osp_private.doc_check_file_md, osp_private.doc_check_file_md, text, text);
    DROP FUNCTION IF EXISTS osp_private.doc_check_md_json(osp_private.doc_check_file_md);
  END IF;
END
$typed$;
DROP TABLE IF EXISTS osp_private.doc_check_file_md;
DROP FUNCTION IF EXISTS osp_private.doc_check_md_cleanup();
COMMIT;
