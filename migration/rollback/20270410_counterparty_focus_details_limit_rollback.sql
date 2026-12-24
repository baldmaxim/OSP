-- ОТКАТ 20270410_counterparty_focus_details_limit (только Яндекс).
-- Возвращает предел 20270405: проверка формы counterparties_focus_details_shape — снова не больше 262144 байт; комментарий колонки прежний.
-- ОТКАЗЫВАЕТ, ничего не меняя, если хоть у одной карточки (в том числе удалённой) focus_details::text больше 262144 байт: данные не
-- удаляются и не усекаются. Такие сведения сначала очищают сознательным отдельным UPDATE — под учёткой базы Яндекса и служебным пропуском
-- (application_name = 'osp:internal', как в начале этого файла):
--   UPDATE public.counterparties SET focus_details = NULL WHERE octet_length(focus_details::text) > 262144;
-- Значения в журнал базы не попадают (только имя столбца); после отката и повторной загрузки выгрузки такие сведения снова не поместятся.
-- Ключ registry у оставшихся записей сохраняется: прежний образ читает их без ошибок, но его детальный импорт этот ключ сотрёт.
-- Колонки нет (уже выполнен откат 20270405) — менять нечего.
-- Порядок: сначала этот откат, затем откат 20270405 (тот удаляет колонку вместе с проверкой).
-- Таблица контрагентов блокируется на время проверки и отката (ACCESS EXCLUSIVE): запись карточек и воркер ждут конца транзакции.
-- Запускать только по согласованию владельца под учёткой базы Яндекса. После успешного отката для повторной выкладки удалить запись этой
-- миграции из osp_meta.schema_migrations отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE public.counterparties IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_big boolean := false;
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат предела расширенных сведений Контур.Фокус требует служебного пропуска';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = 'public.counterparties'::regclass AND a.attname = 'focus_details' AND a.attnum > 0 AND NOT a.attisdropped) THEN
    RETURN;
  END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.counterparties c WHERE octet_length(c.focus_details::text) > 262144)' INTO v_big;
  IF v_big THEN
    RAISE EXCEPTION 'Откат запрещён: у карточек контрагентов (в том числе удалённых) расширенные сведения Контур.Фокус (focus_details) больше 262144 байт; данные не удаляются и не усекаются';
  END IF;
  -- Проверка заменяется ТОЛЬКО если сейчас стоит предел 20270410: после повторного запуска менять нечего.
  IF EXISTS (SELECT 1 FROM pg_constraint c
              WHERE c.conrelid = 'public.counterparties'::regclass AND c.conname = 'counterparties_focus_details_shape'
                AND pg_get_constraintdef(c.oid) LIKE '%4194304%') THEN
    ALTER TABLE public.counterparties DROP CONSTRAINT counterparties_focus_details_shape;
    ALTER TABLE public.counterparties ADD CONSTRAINT counterparties_focus_details_shape CHECK (
      focus_details IS NULL
      OR (jsonb_typeof(focus_details) = 'object'
          AND focus_details ? 'version'
          AND focus_details ? 'reportDate'
          AND octet_length(focus_details::text) <= 262144)
    );
    COMMENT ON COLUMN public.counterparties.focus_details IS
      'Расширенные сведения Контур.Фокус из детальной выгрузки одной компании (объект версии 1: version, reportDate, контакты, руководители, учредители, финансы и др.); пишет только импорт osp-api; очищается при смене ИНН или КПП; шлюз /api/db колонку не отдаёт';
  END IF;
END
$$;
COMMIT;
