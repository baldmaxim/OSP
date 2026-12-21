-- ОТКАТ 20270402_identity_access_grants (только Яндекс).
-- Убирает идентификатор допуска и отметку отзыва со связей учётки СУ-10 — состояние после 20270112: отзыв доступа снова закрывает
-- только сессии. Нужен лишь вместе с возвратом службы osp-api, выпущенной ДО этапа 3: сначала вернуть прежний образ, потом откат.
-- Прежней службе колонки не мешают — без причины откат не нужен. Служба этапа 3 без колонок не падает: вход, перепроверка, сверка
-- группы и снятие исключения работают как до этапа 3 (отзывают только сессии), приём файлов сотрудников СУ-10 отвечает 503 OSP_SCHEMA_MISSING,
-- воркер откладывает их задания — поэтому откат под образом этапа 3 тоже безопасен (но допуска у образа этапа 3 при этом нет).
-- ОТКАЗЫВАЕТ, ничего не меняя, если в очереди импорта «Контур.Фокус» есть задание сотрудника, запомнившее идентификатор допуска
-- (owner_access_grant, 20270401): без колонки воркер не отличил бы живое задание от задания, чей допуск уже закрыт. Очередь на время
-- проверки закрыта от записи (LOCK … SHARE MODE). Порядок:
-- сначала откат 20270401_counterparty_focus_user_jobs, затем этот.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. Данные связей (issuer, subject, user_id) не меняются; теряются
-- лишь идентификаторы допуска и сведения о закрытых допусках (после повторной выкладки все допуски снова действуют, а сессии
-- и так отозваны). После успешного отката для повторной выкладки удалить запись этой миграции из osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE osp_auth.identity_links IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_has boolean := false;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат допуска СУ-10 требует служебного пропуска';
  END IF;
  -- Очередь и колонка владельца появляются миграцией 20270401: на более раннем состоянии базы проверять нечего.
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL THEN
    -- Очередь закрывается от записи на время проверки: задание не появится между проверкой и удалением колонок.
    LOCK TABLE osp_private.counterparty_focus_import_jobs IN SHARE MODE;
  END IF;
  IF to_regclass('osp_private.counterparty_focus_import_jobs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = to_regclass('osp_private.counterparty_focus_import_jobs')
                    AND a.attname = 'owner_access_grant' AND a.attnum > 0 AND NOT a.attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM osp_private.counterparty_focus_import_jobs WHERE owner_access_grant IS NOT NULL)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'Откат запрещён: в очереди импорта есть задания сотрудников с идентификатором допуска СУ-10 (owner_access_grant); сначала откат 20270401_counterparty_focus_user_jobs';
    END IF;
  END IF;
END
$$;

ALTER TABLE osp_auth.identity_links DROP CONSTRAINT IF EXISTS identity_links_access_check;
ALTER TABLE osp_auth.identity_links
  DROP COLUMN IF EXISTS access_revoked_reason,
  DROP COLUMN IF EXISTS access_revoked_at,
  DROP COLUMN IF EXISTS access_grant;
COMMIT;
