-- АВАРИЙНЫЙ ОТКАТ миграции 20270329_tender_dept_rights (обе базы): четыре строки направлений тендеров
-- (`tenders_dept_construction|warranty|joint|other`) удаляются у всех ролей — и выданные миграцией, и настроенные вручную
-- в «Правах доступа». Остальные права, роли и данные не меняются.
-- ВНИМАНИЕ: делать ТОЛЬКО вместе с откатом интерфейса (прежняя сборка без прав по направлениям). Обновлённый интерфейс без этих
-- строк строго закрывает тендеры у всех ролей, кроме администратора («Нет доступа к направлениям тендеров»).
-- Одной транзакцией, повтор безопасен.
-- В базе Яндекса строка миграции в osp_meta.schema_migrations после отката ОСТАЁТСЯ (как у других откатов): для повторной
-- выкладки через migrate.sh сначала
--   delete from osp_meta.schema_migrations where name = '20270329_tender_dept_rights';
-- Сам файл миграции при повторном применении вручную безопасен и после отката. Отметка служебной операции нужна базе Яндекса
-- (правила role_permissions пускают запись только её); в Supabase она ни на что не влияет.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

DELETE FROM public.role_permissions
WHERE section IN ('tenders_dept_construction', 'tenders_dept_warranty', 'tenders_dept_joint', 'tenders_dept_other');

COMMIT;
