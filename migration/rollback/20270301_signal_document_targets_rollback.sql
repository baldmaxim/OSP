-- Ссылки, подтверждённые пользователями, и история сохраняются.
DROP FUNCTION IF EXISTS osp_private.signal_enqueue_document_targets();
DROP FUNCTION IF EXISTS osp_private.signal_document_sources();
ALTER TABLE IF EXISTS osp_private.signal_meta DROP COLUMN IF EXISTS document_recheck_pending;
DROP FUNCTION IF EXISTS osp_private.signal_confirm_document(uuid, uuid, text, boolean, text, text, text, text, bigint, text, bigint);
DROP FUNCTION IF EXISTS osp_private.signal_match_file_nodes(uuid[], text[], uuid[], text[], uuid[], int);
DROP FUNCTION IF EXISTS osp_private.signal_targets(uuid, text, uuid, text, int);
DROP FUNCTION IF EXISTS osp_private.signal_document_target(uuid, uuid, bigint);
