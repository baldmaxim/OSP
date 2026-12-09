-- АВАРИЙНЫЙ ОТКАТ 20270313_responsible_eligibility: убирается функция списка responsible_candidates — страницы /dc-requests
-- возвращаются к прежним правилам выбора (СТО — list_sto_employees, статус ОКС — роль «Отдела по удорожанию», ответственный
-- заявки — «Инженер ОСП» по ФИО среди пользователей), вкладка /admin → «Ответственные» показывает, что настройка недоступна.
-- Ничего не теряется: настройка (responsible_pickers, responsible_eligibility) и ответственные заявок (responsible_user_id,
-- responsible_name) остаются — повторное применение миграции вернёт функцию, начальную настройку и перенос не повторит.
-- Убрать настройку совсем (решения администратора теряются; сначала снимите их):
--   select e.picker_key, e.role, e.user_id, e.allow from public.responsible_eligibility e order by 1, 2, 3;
--   DROP TABLE public.responsible_eligibility; DROP TABLE public.responsible_pickers;
-- Шлюз (allow.json, db-sections.json) откатывать не нужно: вызов отсутствующей функции страница принимает за «нет миграции».
-- Одной транзакцией, повтор безопасен. Подходит обеим базам (Supabase и Яндекса).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.responsible_candidates(text);

COMMIT;
