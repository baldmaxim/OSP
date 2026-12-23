-- ОТКАТ 20270406_doc_check_request_processing (только Яндекс).
-- Убирает закрытую таблицу журнала обработки ИИ по хешу корпуса документов заявки ДП/ДС (osp_private.doc_check_request_processing) вместе с её
-- индексами, ограничениями и правилом по строкам. Заявки, ключи API и документы не затрагиваются: журнал в них ничего не менял.
-- ОТКАЗЫВАЕТ, ничего не меняя, если в журнале есть хоть одна запись: данные не удаляются молча. Остановить запись в журнал без отката можно,
-- выключив выгрузку (OSP_DOC_REVIEW=0) или отозвав ключ doc_review; для отката записи убрать вручную под ответственностью владельца
-- (DELETE из закрытой таблицы со служебным пропуском), после чего повторить откат.
-- Блокировки (ACCESS EXCLUSIVE) — сразу и в одном порядке: сначала public.doc_check_requests и osp_private.api_keys, потом журнал. Удаление таблицы
-- снимает её внешние ключи на эти две таблицы и всё равно взяло бы их; взятые после журнала, они дали бы взаимную блокировку с идущим PUT
-- (он держит строки заявки и ключа и ждёт журнал). Пока откат ждёт и идёт (до lock_timeout, 10 с), чтение заявок портала и поиск ключей API
-- тоже ждут: запускать в тихое время. Занято дольше — откат прервётся по lock_timeout, ничего не изменив; повторить.
-- Новая сборка osp-api работает и без таблицы: методы журнала отвечают 503 OSP_UNAVAILABLE, остальные методы выгрузки — как прежде. Поэтому откат
-- базы не требует отката кода.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Запись этой миграции в osp_meta.schema_migrations откат НЕ трогает
-- (как у других откатов): для повторной выкладки удалить её отдельно:
--   delete from osp_meta.schema_migrations where name = '20270406_doc_check_request_processing';
-- Повтор безопасен: если таблицы уже нет, откат ничего не меняет.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
DO $lock$
BEGIN
  IF to_regclass('osp_private.doc_check_request_processing') IS NOT NULL THEN
    LOCK TABLE public.doc_check_requests, osp_private.api_keys, osp_private.doc_check_request_processing IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$lock$;

DO $$
DECLARE
  v_has boolean;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат журнала обработки ИИ требует служебного пропуска';
  END IF;
  IF to_regclass('osp_private.doc_check_request_processing') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM osp_private.doc_check_request_processing)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'Откат запрещён: в osp_private.doc_check_request_processing есть записи журнала обработки; данные не удаляются';
    END IF;
  END IF;
END
$$;

-- Без CASCADE: зависимости не скрываем (у таблицы их нет — на неё никто не ссылается).
DROP TABLE IF EXISTS osp_private.doc_check_request_processing;
COMMIT;
