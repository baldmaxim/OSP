-- После 20270312_signal_upload_link_choice: загрузка файла заявки в SIGNAL без привязки к договору. Строки «OK …» / «FAIL …»; только каталог.
SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                          WHERE n.nspname = 'osp_private' AND p.proname = 'signal_upload_finish' AND p.prosrc LIKE '%link-choice:1%'
                            AND p.prosecdef AND 'application_name=osp:internal' = ANY (coalesce(p.proconfig, '{}'))
                            AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                             WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
            THEN 'OK Signal-загрузка: итог без привязки (link-choice:1), функция с пропуском и без выдачи «всем»'
            ELSE 'FAIL Signal-загрузка: нет итога без привязки (signal_upload_finish без метки link-choice:1) или функция открыта' END;

SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('osp_private.signal_uploads') AND contype = 'c'
                           AND pg_get_constraintdef(oid) LIKE '%''uploaded''::text%')
            THEN 'OK Signal-загрузка: журнал принимает статус uploaded (загружен без привязки)'
            ELSE 'FAIL Signal-загрузка: журнал не принимает статус uploaded' END;
