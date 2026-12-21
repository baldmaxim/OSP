-- Проверка 20270403_signal_upload_files_order на копии или проде. Только каталог PostgreSQL: до миграции — FAIL, а не ошибка
-- (tests/db/checks-fail-safe.test.mjs); поведение ключа — в 20270403_signal_upload_files_order.check.sql.
SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                          WHERE n.nspname = 'osp_private' AND p.proname = 'signal_order_key' AND p.provolatile = 'i'
                            AND pg_get_function_arguments(p.oid) = 'p_name text' AND p.prorettype = 'text'::regtype
                            AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                             WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
            THEN 'OK Signal-порядок: signal_order_key — неизменяемая функция ключа, без выдачи «всем»'
            ELSE 'FAIL Signal-порядок: нет signal_order_key, она не IMMUTABLE или открыта «всем»' END;

SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                          WHERE n.nspname = 'osp_private' AND p.proname = 'signal_upload_files' AND p.prosecdef
                            AND pg_get_function_arguments(p.oid) = 'p_request uuid, p_parent uuid'
                            AND 'application_name=osp:internal' = ANY (coalesce(p.proconfig, '{}'))
                            AND 'search_path=osp_private, public, pg_temp' = ANY (coalesce(p.proconfig, '{}'))
                            AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                             WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
            THEN 'OK Signal-загрузка: signal_upload_files — с пропуском, фиксированным search_path и без выдачи «всем»'
            ELSE 'FAIL Signal-загрузка: нет signal_upload_files или она без пропуска, search_path или открыта «всем»' END;

SELECT CASE WHEN (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'osp_private'
                     AND p.proname IN ('signal_upload_folders', 'signal_targets', 'signal_folders_search', 'signal_contract_view', 'signal_tree', 'signal_unassigned')
                     AND p.prosrc LIKE '%signal_order_key%' AND p.prosecdef) = 6
            THEN 'OK Signal-порядок: все шесть выдач (папки загрузки, выбор документа, поиск папки, карточка договора, дерево, папки без объекта) сортируют по ключу имени'
            ELSE 'FAIL Signal-порядок: не все шесть выдач сортируют по signal_order_key' END;

SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                          WHERE n.nspname = 'osp_private' AND p.proname = 'signal_upload_folders' AND p.prosrc LIKE '%''k1'' || chr(31)%')
            THEN 'OK Signal-порядок: курсор списка папок загрузки — с префиксом версии k1'
            ELSE 'FAIL Signal-порядок: курсор списка папок загрузки без префикса версии' END;
