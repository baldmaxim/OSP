-- Проверка выбора файлов и папок в SIGNAL. Только каталог PostgreSQL.
SELECT CASE WHEN count(*) = 6 AND bool_and(NOT EXISTS (
  SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
)) THEN 'OK Signal: функции выбора документов закрыты для PUBLIC'
   ELSE 'FAIL Signal: функции выбора документов отсутствуют или открыты' END
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'osp_private' AND p.proname IN (
  'signal_document_target', 'signal_targets', 'signal_match_file_nodes', 'signal_confirm_document', 'signal_enqueue_document_targets', 'signal_document_sources');

SELECT CASE WHEN EXISTS (
  SELECT 1 FROM pg_attribute
  WHERE attrelid = to_regclass('osp_private.signal_meta') AND attname = 'document_recheck_pending' AND NOT attisdropped
) THEN 'OK Signal: очередь поддерживает пересчёт по новому правилу'
  ELSE 'FAIL Signal: отсутствует признак пересчёта' END;
