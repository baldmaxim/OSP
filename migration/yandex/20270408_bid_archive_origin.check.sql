SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'osp_private'
    AND table_name = 'bid_vor_archive' AND column_name = 'source_version' AND data_type = 'text' AND is_nullable = 'YES')
  AND pg_get_functiondef('osp_private.bid_vor_archive_keep()'::regprocedure) LIKE '%f.source_version%'
  THEN 'OK' ELSE 'FAIL' END || ' источник архивной ВОР';
