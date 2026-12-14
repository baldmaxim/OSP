-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270322_object_gpr_6_2.sql (база Яндекса): убрать ГПР «Событие 6.2», заполненный
-- миграцией, — только если после неё его не правили. Правки уже были (в истории есть записи позже «Миграция 20270322»)
-- или подрядчики добавлены — отказ без изменений: удалять чужую работу откат не должен, решать — владельцу.
-- Удаление идёт с отметкой загрузки (osp.object_gsr_import): построчная история не пишется; запись «import» миграции
-- удаляется. Одной транзакцией, повтор безопасен (второй раз удалять нечего).
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

DO $$
DECLARE
  v_object constant uuid := 'b36691aa-3be5-4be1-9d95-51b66da602e1';
  v_mig timestamptz;
  v_count integer;
BEGIN
  SELECT min(l.changed_at) INTO v_mig FROM public.object_gsr_log l
  WHERE l.object_id = v_object AND l.changed_by_name = 'Миграция 20270322';
  IF v_mig IS NULL THEN
    RAISE NOTICE 'Откат 20270322: записи миграции нет — нечего откатывать';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.object_gsr_log l WHERE l.object_id = v_object AND l.changed_at > v_mig
             AND l.changed_by_name IS DISTINCT FROM 'Миграция 20270322')
     OR EXISTS (SELECT 1 FROM public.object_gsr_contractors c WHERE c.object_id = v_object) THEN
    RAISE EXCEPTION 'Откат 20270322: ГПР 6.2 уже правили после миграции — откат отменён, данные не тронуты';
  END IF;
  PERFORM set_config('osp.object_gsr_import', 'on', true);
  DELETE FROM public.object_gsr_items i WHERE i.object_id = v_object AND i.parent_id IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('osp.object_gsr_import', 'off', true);
  DELETE FROM public.object_gsr_log l WHERE l.object_id = v_object AND l.changed_by_name = 'Миграция 20270322';
  IF EXISTS (SELECT 1 FROM public.object_gsr_items i WHERE i.object_id = v_object) THEN
    RAISE EXCEPTION 'Откат 20270322: позиции остались — откат отменён';
  END IF;
  RAISE NOTICE 'Откат 20270322: удалено позиций верхнего уровня % (с подпозициями)', v_count;
END
$$;

COMMIT;
