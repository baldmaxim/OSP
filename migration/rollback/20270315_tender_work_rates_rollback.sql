-- АВАРИЙНЫЙ ОТКАТ миграции 20270315_tender_work_rates (обе базы): цены работ, журнал и комментарии позиций закрыты — политики чтения и
-- записи, триггеры расчёта, журнала и «кто изменил» и функции сняты (в базе Яндекса остаются только пропуск служебных операций и
-- правила по строкам, в Supabase — правила без политик и без выдачи вошедшему): вкладка «План затрат» → «Работы» не прочитает и не
-- запишет цены. Применять, если после миграции цены работ или карточка тендера не работают и это нельзя переждать, — и сразу сообщить.
-- Данные НЕ удаляются: таблицы tender_work_rates, tender_work_rate_log и tender_work_position_notes остаются со всеми строками, повторное
-- применение миграции продолжит с ними. Одной транзакцией, повтор безопасен.
-- В базе Яндекса строка миграции в osp_meta.schema_migrations после отката ОСТАЁТСЯ (как у других откатов): без её удаления migrate.sh
-- сочтёт миграцию применённой и не накатит снова. Для повторной выкладки через migrate.sh:
--   delete from osp_meta.schema_migrations where name = '20270315_tender_work_rates';
-- Сам файл миграции при повторном применении вручную безопасен и после отката (таблицы и данные на месте, создаётся остальное).
-- psql под учёткой-владельцем базы Яндекса — с отметкой служебной операции (иначе правила по строкам скроют строки таблиц):
--   select pg_catalog.set_config('application_name', 'osp:internal', false);  -- до BEGIN
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS tender_work_rates_compute ON public.tender_work_rates;
DROP TRIGGER IF EXISTS tender_work_rates_log ON public.tender_work_rates;
DROP TRIGGER IF EXISTS tender_work_position_notes_touch ON public.tender_work_position_notes;

DROP POLICY IF EXISTS work_rates_read ON public.tender_work_rates;
DROP POLICY IF EXISTS work_rates_insert ON public.tender_work_rates;
DROP POLICY IF EXISTS work_rates_update ON public.tender_work_rates;
DROP POLICY IF EXISTS work_rates_delete ON public.tender_work_rates;
DROP POLICY IF EXISTS work_notes_read ON public.tender_work_position_notes;
DROP POLICY IF EXISTS work_notes_insert ON public.tender_work_position_notes;
DROP POLICY IF EXISTS work_notes_update ON public.tender_work_position_notes;
DROP POLICY IF EXISTS work_notes_delete ON public.tender_work_position_notes;
DROP POLICY IF EXISTS work_rate_log_read ON public.tender_work_rate_log;

-- Записи о ролях снятых политик есть только в базе Яндекса; роли authenticated там нет — выдачу снимаем, где она есть (Supabase).
DO $$
BEGIN
  IF to_regclass('osp_meta.policy_roles') IS NOT NULL THEN
    DELETE FROM osp_meta.policy_roles
     WHERE schema_name = 'public'
       AND table_name IN ('tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes')
       AND policy_name IN ('work_rates_read', 'work_rates_insert', 'work_rates_update', 'work_rates_delete',
                           'work_notes_read', 'work_notes_insert', 'work_notes_update', 'work_notes_delete', 'work_rate_log_read');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.tender_work_rates, public.tender_work_rate_log, public.tender_work_position_notes FROM authenticated;
  END IF;
END
$$;

DROP FUNCTION IF EXISTS public.tender_work_rates_compute();
DROP FUNCTION IF EXISTS public.tender_work_rate_log_write();
DROP FUNCTION IF EXISTS public.tender_work_position_notes_touch();
DROP FUNCTION IF EXISTS public.tender_work_can_edit();

COMMIT;
