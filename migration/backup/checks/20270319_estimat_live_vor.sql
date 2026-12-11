-- Живые ВОР EstiMat (только Яндекс). Каталожные проверки, до миграции — FAIL, а не ошибка.
-- Ни строки состава, ни цены, ни отпечатки ключей проверка не читает.
WITH tables(name) AS (VALUES
  ('estimat_bindings'), ('tender_vor_slots'), ('estimat_vor_links'), ('estimat_live_sources'),
  ('estimat_vor_bases'), ('estimat_vor_releases'), ('estimat_kp_basis'), ('integration_requests')
), rel AS (
  SELECT t.name, c.oid, c.relrowsecurity, c.relforcerowsecurity, c.relacl
  FROM tables t LEFT JOIN pg_class c ON c.oid = to_regclass('osp_private.' || t.name) AND c.relkind = 'r'
), fns(sig) AS (VALUES
  ('estimat_user_flags()'), ('estimat_require(text)'), ('estimat_object_ok(uuid,text)'),
  ('estimat_tender_require(uuid,text,uuid)'), ('estimat_link_require(uuid,text)'),
  ('estimat_admin_state()'), ('estimat_binding_set(uuid,uuid,text,text)'),
  ('estimat_binding_live_set(uuid,boolean)'), ('estimat_binding_delete(uuid)'),
  ('estimat_binding_guard()'), ('estimat_slot_guard()'), ('estimat_link_guard()'),
  ('estimat_source_guard()'), ('estimat_source_cleanup()'), ('estimat_basis_guard()'), ('estimat_release_guard()'), ('estimat_kp_basis_guard()'), ('estimat_request_guard()'), ('estimat_reconcile_links()')
), trg(relname, name, fn) AS (VALUES
  ('osp_private.estimat_bindings', 'estimat_binding_guard', 'estimat_binding_guard()'),
  ('osp_private.tender_vor_slots', 'estimat_slot_guard', 'estimat_slot_guard()'),
  ('osp_private.estimat_vor_links', 'estimat_link_guard', 'estimat_link_guard()'),
  ('osp_private.estimat_vor_links', 'estimat_source_cleanup', 'estimat_source_cleanup()'),
  ('osp_private.estimat_live_sources', 'estimat_source_guard', 'estimat_source_guard()'),
  ('osp_private.estimat_vor_bases', 'estimat_basis_guard', 'estimat_basis_guard()'),
  ('osp_private.estimat_vor_releases', 'estimat_release_guard', 'estimat_release_guard()'),
  ('osp_private.estimat_kp_basis', 'estimat_kp_basis_guard', 'estimat_kp_basis_guard()'),
  ('osp_private.integration_requests', 'estimat_request_guard', 'estimat_request_guard()'),
  ('osp_private.estimat_bindings', 'estimat_reconcile_binding', 'estimat_reconcile_links()'),
  ('public.tenders', 'estimat_reconcile_tender', 'estimat_reconcile_links()'),
  ('osp_private.tender_vor_slots', 'estimat_reconcile_slot', 'estimat_reconcile_links()')
), fk(relname, name, target, action) AS (VALUES
  ('estimat_vor_links', 'estimat_vor_links_slot_fk', 'tender_vor_slots', 'c'),
  ('estimat_vor_links', 'estimat_vor_links_source_fk', 'estimat_live_sources', 'a'),
  ('estimat_vor_links', 'estimat_vor_links_start_fk', 'estimat_vor_bases', 'a'),
  ('estimat_vor_links', 'estimat_vor_links_ack_fk', 'estimat_vor_bases', 'a'),
  ('estimat_vor_links', 'estimat_vor_links_release_fk', 'estimat_vor_releases', 'a'),
  ('estimat_vor_releases', 'estimat_vor_releases_link_fk', 'estimat_vor_links', 'c'),
  ('estimat_vor_releases', 'estimat_vor_releases_basis_fk', 'estimat_vor_bases', 'a')
), ix(name, is_unique, is_partial) AS (VALUES
  ('estimat_vor_links_slot_open_key', true, true), ('estimat_vor_links_source_open_key', true, true),
  ('estimat_vor_bases_start_key', true, true), ('estimat_vor_releases_ready_key', true, true),
  ('estimat_vor_links_source_poll_idx', false, true), ('estimat_vor_links_source_history_idx', false, false), ('estimat_live_sources_due_idx', false, false),
  ('estimat_vor_releases_cleanup_idx', false, true), ('integration_requests_expiry_idx', false, false)
), checks(n, ok, what) AS (
  SELECT 1, (SELECT count(*) FROM rel WHERE oid IS NOT NULL AND relrowsecurity AND relforcerowsecurity AND relacl IS NULL) = 8
      AND NOT coalesce(has_schema_privilege('public', to_regnamespace('osp_private'), 'USAGE'), true)
      AND NOT EXISTS (SELECT 1 FROM tables t WHERE to_regclass('public.' || t.name) IS NOT NULL),
    'живые ВОР: восемь закрытых таблиц, FORCE RLS, нет выдач и таблиц в публичной схеме'
  UNION ALL
  SELECT 2, NOT EXISTS (SELECT 1 FROM rel r WHERE
      (SELECT count(*) FROM pg_policy WHERE polrelid = r.oid) <> 1 OR NOT EXISTS (
        SELECT 1 FROM pg_policy p WHERE p.polrelid = r.oid AND p.polname = 'osp_internal'
          AND p.polcmd = '*' AND p.polroles = ARRAY[0]::oid[] AND p.polpermissive
          AND pg_get_expr(p.polqual, p.polrelid) ~ '^\( SELECT osp_private\.bypass\(\) AS bypass\)$'
          AND pg_get_expr(p.polwithcheck, p.polrelid) ~ '^\( SELECT osp_private\.bypass\(\) AS bypass\)$'
      )),
    'у каждой таблицы единственное правило — пропуск служебной операции, в том числе на запись'
  UNION ALL
  SELECT 3, (SELECT count(*) FROM fns f JOIN pg_proc p ON p.oid = to_regprocedure('osp_private.' || f.sig)
      WHERE p.prosecdef AND p.proconfig @> ARRAY['application_name=osp:internal', 'search_path=pg_catalog, pg_temp']) = (SELECT count(*) FROM fns),
    'функции в закрытой схеме: SECURITY DEFINER с отметкой пропуска и фиксированным безопасным search_path'
  UNION ALL
  SELECT 4, (SELECT count(*) FROM trg t JOIN pg_trigger g ON g.tgrelid = to_regclass(t.relname) AND g.tgname = t.name
      WHERE NOT g.tgisinternal AND g.tgenabled = 'O' AND g.tgfoid = to_regprocedure('osp_private.' || t.fn)) = (SELECT count(*) FROM trg)
      AND EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass('osp_private.estimat_vor_links')
        AND g.tgname = 'estimat_source_cleanup' AND g.tgdeferrable AND g.tginitdeferred AND g.tgtype = 9)
      AND (SELECT count(*) FROM pg_trigger g WHERE (g.tgname, g.tgrelid) IN
        (('estimat_kp_basis_guard', to_regclass('osp_private.estimat_kp_basis')),
         ('estimat_request_guard', to_regclass('osp_private.integration_requests'))) AND g.tgtype = 31) = 2,
    'сторожа неизменяемости, принадлежности и пересчёт frozen/active подключены'
  UNION ALL
  SELECT 5, (SELECT count(*) FROM fk f JOIN pg_constraint c ON c.conrelid = to_regclass('osp_private.' || f.relname)
      AND c.conname = f.name WHERE c.contype = 'f' AND c.convalidated
      AND c.confrelid = to_regclass('osp_private.' || f.target) AND c.confdeltype::text = f.action) = (SELECT count(*) FROM fk)
      AND (SELECT count(*) FROM pg_constraint c WHERE c.contype = 'f' AND c.convalidated AND
        c.conrelid = to_regclass('osp_private.estimat_kp_basis') AND c.confrelid IN
        (to_regclass('osp_private.tender_vor_slots'), to_regclass('osp_private.estimat_vor_releases'))) = 2
      AND EXISTS (SELECT 1 FROM pg_constraint c WHERE c.contype = 'f' AND c.convalidated AND
        c.conrelid = to_regclass('osp_private.integration_requests') AND c.confrelid = to_regclass('osp_private.api_keys')),
    'связи слота, базиса и выпуска в одной линии; КП и идемпотентность с внешними ключами'
  UNION ALL
  SELECT 6, (SELECT count(*) FROM ix x JOIN pg_index i ON i.indexrelid = to_regclass('osp_private.' || x.name)
      WHERE i.indisunique = x.is_unique AND (i.indpred IS NOT NULL) = x.is_partial AND i.indisvalid
        AND (x.name <> 'estimat_vor_releases_ready_key' OR pg_get_indexdef(i.indexrelid) LIKE '%(slot_id, link_id, content_token, generator_version)%')) = (SELECT count(*) FROM ix),
    'частичные UNIQUE и индексы опроса, срока запросов и очистки выпусков'
  UNION ALL
  SELECT 7, EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = to_regclass('osp_private.estimat_bindings') AND a.attname = 'live_enabled'
        AND a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = 'false')
      AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('osp_private.estimat_vor_bases')
        AND a.attname IN ('source_name','source_archived','source_deletion_marked') AND a.attnotnull AND NOT a.attisdropped) = 3,
    'новая привязка выключена по умолчанию; базис хранит шапку для сравнения независимо от токена'
  UNION ALL
  SELECT 8, NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','osp_private') AND (c.relname IN
      ('estimat_items','estimat_materials','estimat_dict','estimat_ciphers','estimat_cost_type_ciphers',
       'estimat_stage','estimat_runs','estimat_sync_state','estimat_vors','estimat_vor_items') OR c.relname LIKE 'estimat\_local\_vor%')),
    'копии сметы и локальных ВОР нет'
)
SELECT CASE WHEN ok IS TRUE THEN 'OK' ELSE 'FAIL' END || ' ' || what FROM checks ORDER BY n;
