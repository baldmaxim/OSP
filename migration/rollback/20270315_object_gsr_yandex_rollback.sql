-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270315_object_gsr.sql (база Яндекса): чтение и запись ГСР закрыты (вкладка «ГСР»
-- показывает «ГСР появится после обновления базы»), функции загрузки из Excel нет (шлюз ответит, что функции нет).
-- Данные НЕ удаляются: позиции, подрядчики и история остаются в таблицах (видны только служебным операциям) — повторное
-- применение правил продолжит с ними. Одной транзакцией, повтор безопасен.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  v_table text;
  v_kind text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['object_gsr_items', 'object_gsr_contractors', 'object_gsr_log'] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      CONTINUE;
    END IF;
    FOREACH v_kind IN ARRAY ARRAY['read', 'insert', 'update', 'delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_' || v_kind, v_table);
    END LOOP;
  END LOOP;
END
$$;
DELETE FROM osp_meta.policy_roles WHERE schema_name = 'public'
  AND table_name IN ('object_gsr_items', 'object_gsr_contractors', 'object_gsr_log') AND policy_name <> 'osp_internal';
DROP FUNCTION IF EXISTS public.object_gsr_import(uuid, jsonb, text);

COMMIT;
