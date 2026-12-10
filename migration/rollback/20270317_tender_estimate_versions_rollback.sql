-- АВАРИЙНЫЙ ОТКАТ миграции 20270317_tender_estimate_versions (обе базы): вкладка «ВОР» возвращается к прежней записи — сторож строк
-- ВОР и функция замены сняты, версия у новой строки снова необязательна, таблица версий закрыта (в базе Яндекса остаётся только
-- пропуск служебных операций, в Supabase — правила без политики и без выдачи вошедшему). Клиент, не найдя функции, пишет строки
-- по-старому (удалить строки ВОР + вставить; КП на удалённые строки уходят каскадом — как до миграции).
-- Применять, если после миграции загрузка или удаление ВОР не работают и это нельзя переждать, — и сразу сообщить.
-- Данные НЕ удаляются: версии, столбцы и отметки строк остаются, повторное применение миграции продолжит с ними (строки, записанные
-- после отката без версии, уйдут в текущую версию своего ВОР или в новую legacy).
-- Что остаётся после отката и о чём помнить:
--  • прежние версии с КП (superseded_at не пусто) потребители видят как обычные строки, пока миграция не применена снова;
--    прежнее «удалить строки ВОР» удаляет и их (с КП) — как до миграции;
--  • уникальность номера строки остаётся только среди текущих строк (полную вернуть нельзя: у прежних версий те же номера);
--  • в базе Яндекса прямую вставку и удаление строк ВОР закрывает и шлюз (allow.json в образе API): для прежней записи нужен
--    и откат API (backend) на сборку до этой миграции.
-- В базе Яндекса строка миграции в osp_meta.schema_migrations после отката ОСТАЁТСЯ (как у других откатов): без её удаления
-- migrate.sh сочтёт миграцию применённой и не накатит снова. Для повторной выкладки через migrate.sh:
--   delete from osp_meta.schema_migrations where name = '20270317_tender_estimate_versions';
-- Сам файл миграции при повторном применении вручную безопасен и после отката.
-- psql под учёткой-владельцем базы Яндекса — с отметкой служебной операции (иначе правила по строкам скроют строки таблиц):
--   select pg_catalog.set_config('application_name', 'osp:internal', false);  -- до BEGIN
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS tender_estimate_items_guard ON public.tender_estimate_items;
DROP FUNCTION IF EXISTS public.tender_estimate_items_guard();
DROP FUNCTION IF EXISTS public.tender_estimate_replace(uuid, text, jsonb, uuid, text, uuid, uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.tender_estimate_items') AND attname = 'version_id'
               AND NOT attisdropped) THEN
    ALTER TABLE public.tender_estimate_items ALTER COLUMN version_id DROP NOT NULL;
  END IF;
  IF to_regclass('public.tender_estimate_versions') IS NOT NULL THEN
    DROP POLICY IF EXISTS estimate_versions_read ON public.tender_estimate_versions;
    -- Роли authenticated в базе Яндекса нет — выдачу снимаем, где она есть (Supabase).
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      REVOKE ALL ON TABLE public.tender_estimate_versions FROM authenticated;
    END IF;
  END IF;
  -- Запись о ролях снятой политики есть только в базе Яндекса.
  IF to_regclass('osp_meta.policy_roles') IS NOT NULL THEN
    DELETE FROM osp_meta.policy_roles
     WHERE schema_name = 'public' AND table_name = 'tender_estimate_versions' AND policy_name = 'estimate_versions_read';
  END IF;
END
$$;

COMMIT;
