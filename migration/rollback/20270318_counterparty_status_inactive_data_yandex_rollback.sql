-- АВАРИЙНЫЙ ОТКАТ migration/yandex/20270318_counterparty_status_inactive_data.sql (база Яндекса): всё, что перевела миграция,
-- возвращается как было — по её записям в журнале контрагента (автор «Миграция 20270318»):
--  • вернувшиеся из «Удалённых» снова удалены с прежней датой (old_value события restored), если их не удалили снова иначе;
--  • статус возвращается прежний (old_value события status_changed) — только тем, у кого он всё ещё тот, что поставила
--    миграция (поменянный после выкладки вручную не трогаем). Сначала «Неактивна» → прежний, затем «Действующий» → «Малые суммы».
-- Повторное удаление закроет учётки самостоятельно зарегистрированных подрядчиков (триггер удаления) — как было до миграции.
-- В журнал пишется событие отката (автор «Откат 20270318»); записи миграции остаются.
-- Сначала откатите 20270319 (обмен справочников), если возвращаете «Малые суммы».
-- Для повторной выкладки через migrate.sh удалите запись миграции:
--   delete from osp_meta.schema_migrations where name = '20270318_counterparty_status_inactive_data';
-- Отметка служебной операции нужна: под FORCE RLS без неё строки контрагентов и журнала не видны.
-- Одной транзакцией, повтор безопасен: уже откаченные строки не находятся.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

WITH back AS (
  UPDATE public.counterparties c SET deleted_at = (l.old_value #>> '{}')::timestamptz
  FROM public.counterparty_audit_log l
  WHERE l.counterparty_id = c.id AND l.event_type = 'restored' AND l.changed_by_name = 'Миграция 20270318'
    AND c.deleted_at IS NULL AND l.old_value IS NOT NULL
  RETURNING c.id
)
INSERT INTO public.counterparty_audit_log
  (counterparty_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
SELECT id, 'soft_deleted', NULL, NULL, NULL, 'Перенесён в «Удалённые»: откат миграции 20270318', 'script', 'Откат 20270318'
FROM back;

WITH back AS (
  UPDATE public.counterparties c SET status = (l.old_value #>> '{}')::public.counterparty_status
  FROM public.counterparty_audit_log l
  WHERE l.counterparty_id = c.id AND l.event_type = 'status_changed' AND l.changed_by_name = 'Миграция 20270318'
    AND l.new_value = '"inactive"'::jsonb AND c.status::text = 'inactive'
  RETURNING c.id, l.old_value
)
INSERT INTO public.counterparty_audit_log
  (counterparty_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
SELECT id, 'status_changed', 'status', '"inactive"'::jsonb, old_value, 'Статус: откат миграции 20270318', 'script', 'Откат 20270318'
FROM back;

WITH back AS (
  UPDATE public.counterparties c SET status = 'limited'
  FROM public.counterparty_audit_log l
  WHERE l.counterparty_id = c.id AND l.event_type = 'status_changed' AND l.changed_by_name = 'Миграция 20270318'
    AND l.old_value = '"limited"'::jsonb AND l.new_value = '"active"'::jsonb AND c.status::text = 'active'
  RETURNING c.id
)
INSERT INTO public.counterparty_audit_log
  (counterparty_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
SELECT id, 'status_changed', 'status', '"active"'::jsonb, '"limited"'::jsonb, 'Статус: откат миграции 20270318', 'script', 'Откат 20270318'
FROM back;

COMMIT;
