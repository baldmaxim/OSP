-- После 20270308_signal_upload: загрузка файла заявки в SIGNAL (только база Яндекса). Строки «OK …» / «FAIL …».
-- Только каталог и строка signal_meta: поведение функций, права и итоги — tests/osp-api/signal-upload-db.test.mjs.
SELECT CASE WHEN count(*) = 4 AND bool_and(p.prosecdef) AND bool_and('application_name=osp:internal' = ANY (coalesce(p.proconfig, '{}')))
              AND bool_and(EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=osp_private, public, pg_temp%'))
              AND bool_and(NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
            THEN 'OK Signal-загрузка: четыре служебные функции с пропуском, фиксированным search_path и без выдачи «всем»'
            ELSE 'FAIL Signal-загрузка: функций не четыре, нет пропуска или они выданы «всем»' END
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'osp_private' AND p.proname IN ('signal_upload_allowed', 'signal_upload_folders', 'signal_upload_begin', 'signal_upload_finish');

SELECT CASE WHEN c.relrowsecurity AND c.relforcerowsecurity
              AND (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) = 1
              AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'osp_internal'
                            AND pg_get_expr(p.polqual, p.polrelid) LIKE '%osp_private.bypass()%'
                            AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%osp_private.bypass()%')
              AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                               WHERE g.table_schema = 'osp_private' AND g.table_name = 'signal_uploads' AND g.grantee = 'PUBLIC')
            THEN 'OK Signal-загрузка: журнал signal_uploads — правила по строкам действуют на владельца, только пропуск служебных функций'
            ELSE 'FAIL Signal-загрузка: журнал signal_uploads без правил по строкам или открыт' END
FROM pg_class c WHERE c.oid = to_regclass('osp_private.signal_uploads')
UNION ALL
SELECT 'FAIL Signal-загрузка: нет журнала signal_uploads' WHERE to_regclass('osp_private.signal_uploads') IS NULL;

SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('osp_private.signal_uploads') AND contype = 'f')
              AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('osp_private.signal_uploads') AND contype = 'c'
                            AND pg_get_constraintdef(oid) LIKE '%open%' AND pg_get_constraintdef(oid) LIKE '%uploaded_not_linked%')
            THEN 'OK Signal-загрузка: журнал без внешних ключей (след созданного в SIGNAL переживает договор), статусы open / linked / uploaded_not_linked'
            ELSE 'FAIL Signal-загрузка: у журнала внешние ключи или нет проверки статуса' END;

SELECT CASE WHEN EXISTS (SELECT 1 FROM osp_private.signal_meta WHERE id = 1 AND schema_version = 1)
              AND to_regprocedure('osp_private.signal_confirm_document(uuid, uuid, text, boolean, text, text, text, text, bigint, text, bigint)') IS NOT NULL
            THEN 'OK Signal-загрузка: версия схемы сверки прежняя (1), подтверждение документа на месте'
            ELSE 'FAIL Signal-загрузка: изменилась версия схемы сверки или нет подтверждения документа' END;
