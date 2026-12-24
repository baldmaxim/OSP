-- До включения фильтра допустимо вернуть прежнее тело триггера.
-- После включения фильтра оставлять триггер и происхождение, откатывать только UI.
-- Колонку не удалять, иначе архив утратит подтверждение источника.
CREATE OR REPLACE FUNCTION osp_private.bid_vor_archive_keep() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO osp_private.bid_vor_archive (s3_document_id, tender_id, title, doc_created_at, positions)
  SELECT OLD.id, f.tender_id, regexp_replace(OLD.file_name, '\.(xlsx|xlsm|xls)$', '', 'i'), OLD.created_at,
         osp_private.bid_slim_positions(f.positions)
  FROM osp_private.bid_vor_files f
  WHERE f.s3_document_id = OLD.id AND f.status = 'ok'
    AND EXISTS (SELECT 1 FROM public.tenders t WHERE t.id = f.tender_id)
  ON CONFLICT (s3_document_id) DO NOTHING;
  DELETE FROM osp_private.bid_vor_archive WHERE archived_at < now() - interval '1 year';
  RETURN OLD;
END
$$;
