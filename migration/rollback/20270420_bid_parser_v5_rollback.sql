-- АВАРИЙНЫЙ ОТКАТ 20270420_bid_parser_v5 (только база Яндекса).
--
-- Порядок отката волны: СНАЧАЛА откатывается служба с сайтом (deploy-server.sh rollback), базу не трогают. Прежняя служба
-- считает bid:5 чужой версией и перечитывает такие файлы в bid:4, а база всё это время доверяет обеим версиям — ничего не
-- пропадает. Обычно на этом откат закончен. Этот файл — только если нужно вернуть и базу; служба к этому моменту прежняя.
--
-- Ждать, пока строк bid:5 не останется, нельзя: очередь службы берёт не все тендеры, а архив удалённых ведомостей не
-- перечитывается вовсе. Поэтому откат сам переводит все строки bid:5 в bid:4 (позиции у версий одинаковые, parsed_at не
-- меняется) и убирает из условий перечень примечаний — всё начиная со строки с отметкой «!!!!!!»: прежний сайт показывал бы
-- её всегда. Затем четыре функции получают прежние тела (20270409 и 20270413), bid_parser_known удаляется. Запись миграции
-- удаляется, чтобы её можно было применить повторно: после этого служба перечитает файлы заново. Одной транзакцией,
-- повтор безопасен.
--
-- ПОРЯДОК с соседями: сначала этот откат, потом 20270413_bid_kp_confirm (с 20270409 так же). После отката 20270413 этот
-- файл не запускать: он заново создал бы bid_kp_grown без остальных функций подтверждения. Повторное применение 20270413
-- (или 20270409) возвращает их функциям список версий из их файлов ('bid:3', 'bid:4') — после него 20270420 применить
-- снова; если её запись осталась в osp_meta.schema_migrations, сначала удалить запись: иначе migrate.sh её пропустит.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';

UPDATE osp_private.bid_vor_files f
SET source_version = 'bid:4',
    conditions = (
      SELECT coalesce(jsonb_agg(c.line ORDER BY c.n), '[]'::jsonb)
      FROM jsonb_array_elements(f.conditions) WITH ORDINALITY AS c(line, n)
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(f.conditions) WITH ORDINALITY AS mark(line, n)
                        WHERE mark.n <= c.n AND mark.line #>> '{}' LIKE '!!!!!! %'))
WHERE f.source_version = 'bid:5';

UPDATE osp_private.bid_vor_archive SET source_version = 'bid:4' WHERE source_version = 'bid:5';

CREATE OR REPLACE FUNCTION osp_private.bid_known_positions(p_tender uuid, p_keys text[], OUT known jsonb, OUT complete boolean)
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  WITH docs AS (
    SELECT d.id FROM public.s3_documents d
    WHERE d.owner_type = 'tender' AND d.owner_id = p_tender AND d.doc_category IN ('vor_statement', 'vor')
      AND d.file_name ~* '\.(xlsx|xlsm|xls)$'
      AND NOT EXISTS (SELECT 1 FROM public.bid_vor_superseded(p_tender) s WHERE s.file_id = d.id)
  )
  SELECT
    (SELECT coalesce(jsonb_object_agg(x.k, jsonb_build_object('name', x.n, 'unit', x.u, 'volume', x.v)), '{}'::jsonb)
     FROM (
       SELECT p ->> 'key' AS k, min(p ->> 'name') AS n, min(p ->> 'unit') AS u, round(sum((p ->> 'volume')::numeric), 4) AS v
       FROM docs JOIN osp_private.bid_vor_files f ON f.s3_document_id = docs.id AND f.status = 'ok' AND f.source_version IN ('bid:3', 'bid:4')
       CROSS JOIN LATERAL jsonb_array_elements(f.positions) p
       WHERE coalesce(p ->> 'key', '') <> '' AND p ->> 'key' = ANY (p_keys)
       GROUP BY p ->> 'key'
     ) x),
    EXISTS (SELECT 1 FROM docs)
      AND NOT EXISTS (SELECT 1 FROM docs LEFT JOIN osp_private.bid_vor_files f ON f.s3_document_id = docs.id AND f.status = 'ok'
                      WHERE f.s3_document_id IS NULL)
$$;

CREATE OR REPLACE FUNCTION public.bid_positions(p_tender uuid)
RETURNS TABLE (file_id uuid, title text, status text, error text, positions jsonb, structure jsonb, conditions jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_access text;
BEGIN
  IF public.osp_counterparty_id() IS NULL THEN
    -- Администратор в просмотре «как подрядчик»: организации у него нет, проверять её доступ нечем — ведомости тендера целиком.
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'Позиции ВОР — только для подрядчика' USING ERRCODE = '42501';
    END IF;
  ELSE
    v_access := public.bid_access(p_tender);
    IF v_access IS NULL THEN
      RAISE EXCEPTION 'Сначала подайте заявку на участие в этом тендере' USING ERRCODE = '42501';
    END IF;
    IF v_access = 'rejected' OR (public.osp_self_registered() AND NOT public.bid_tender_open(p_tender)) THEN
      RETURN;
    END IF;
  END IF;
  RETURN QUERY
  SELECT d.id, regexp_replace(d.file_name, '\.(xlsx|xlsm|xls)$', '', 'i'), CASE WHEN f.status = 'ok' AND NOT trusted THEN 'error' ELSE coalesce(f.status, 'pending') END,
         CASE WHEN f.status = 'ok' AND NOT trusted THEN 'preparing' ELSE f.error END,
         CASE WHEN trusted THEN f.positions ELSE '[]'::jsonb END, CASE WHEN trusted THEN f.structure ELSE '[]'::jsonb END, CASE WHEN trusted THEN f.conditions ELSE '[]'::jsonb END
  FROM public.s3_documents d
  LEFT JOIN osp_private.bid_vor_files f ON f.s3_document_id = d.id
  CROSS JOIN LATERAL (SELECT coalesce(f.status = 'ok' AND f.source_version IN ('bid:3', 'bid:4'), false) AS trusted) v
  WHERE d.owner_type = 'tender' AND d.owner_id = p_tender AND d.doc_category IN ('vor_statement', 'vor')
    AND d.file_name ~* '\.(xlsx|xlsm|xls)$'
    AND NOT EXISTS (SELECT 1 FROM public.bid_vor_superseded(p_tender) s WHERE s.file_id = d.id)
  ORDER BY d.created_at DESC, d.id;
END $$;

CREATE OR REPLACE FUNCTION public.bid_vor_changes(p_tender uuid)
RETURNS TABLE (file_id uuid, created_at timestamptz, tracked boolean, separate boolean, valuable boolean,
               prior_id uuid, prior_title text, prior_at timestamptz, positions jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_access text;
BEGIN
  IF public.osp_counterparty_id() IS NULL THEN
    IF NOT public.osp_is_employee() THEN
      RAISE EXCEPTION 'Изменения ВОР — только для подрядчика' USING ERRCODE = '42501';
    END IF;
  ELSE
    v_access := public.bid_access(p_tender);
    IF v_access IS NULL OR v_access = 'rejected' OR (public.osp_self_registered() AND NOT public.bid_tender_open(p_tender)) THEN
      RETURN;
    END IF;
  END IF;
  RETURN QUERY
  WITH sup AS MATERIALIZED (SELECT s.file_id FROM public.bid_vor_superseded(p_tender) s),
  cur AS (
    SELECT d.id, d.created_at, lower(btrim(regexp_replace(d.file_name, '\.(xlsx|xlsm|xls)$', '', 'i'))) AS title_key,
           d.version_group_id, s.estimate_name, s.prior_document_ids, s.separate_at, s.id IS NOT NULL AS tracked
    FROM public.s3_documents d
    LEFT JOIN LATERAL (SELECT x.* FROM public.tender_supply_sources x
                       WHERE x.tender_id = p_tender AND x.s3_document_id = d.id ORDER BY x.updated_at DESC LIMIT 1) s ON true
    WHERE d.owner_type = 'tender' AND d.owner_id = p_tender AND d.doc_category IN ('vor_statement', 'vor')
      AND d.file_name ~* '\.(xlsx|xlsm|xls)$'
      AND NOT EXISTS (SELECT 1 FROM sup WHERE sup.file_id = d.id)
  )
  SELECT c.id, c.created_at, c.tracked, c.separate_at IS NOT NULL,
         c.estimate_name IS NOT NULL AND EXISTS (SELECT 1 FROM public.tender_vor_supply_rates r
                                                 WHERE r.tender_id = p_tender AND r.estimate_name = c.estimate_name),
         pr.id, pr.title, pr.at, pr.positions
  FROM cur c
  LEFT JOIN LATERAL (
    WITH cand AS (
      SELECT x.id FROM unnest(coalesce(c.prior_document_ids, '{}'::uuid[])) AS x(id)
      UNION
      SELECT r.old_document_id FROM public.tender_supply_revisions r
      WHERE r.tender_id = p_tender AND c.estimate_name IS NOT NULL AND r.estimate_name = c.estimate_name AND r.old_document_id IS NOT NULL
      UNION
      SELECT a.s3_document_id FROM osp_private.bid_vor_archive a
      WHERE a.tender_id = p_tender AND lower(btrim(a.title)) = c.title_key
      UNION
      SELECT g.id FROM public.s3_documents g
      WHERE c.version_group_id IS NOT NULL AND g.version_group_id = c.version_group_id
        AND g.owner_type = 'tender' AND g.owner_id = p_tender AND g.id <> c.id
    ),
    found AS (
      SELECT d.id, regexp_replace(d.file_name, '\.(xlsx|xlsm|xls)$', '', 'i') AS title, d.created_at AS at,
             CASE WHEN f.source_version IN ('bid:3', 'bid:4') THEN osp_private.bid_slim_positions(f.positions) END AS positions
      FROM cand JOIN public.s3_documents d ON d.id = cand.id AND d.owner_type = 'tender' AND d.owner_id = p_tender
      JOIN osp_private.bid_vor_files f ON f.s3_document_id = d.id AND f.status = 'ok'
      WHERE EXISTS (SELECT 1 FROM sup WHERE sup.file_id = d.id)
      UNION ALL
      SELECT a.s3_document_id, a.title, coalesce(a.doc_created_at, a.archived_at), CASE WHEN a.source_version IN ('bid:3', 'bid:4') THEN a.positions END
      FROM cand JOIN osp_private.bid_vor_archive a ON a.s3_document_id = cand.id AND a.tender_id = p_tender
    )
    SELECT found.* FROM found
    WHERE found.id <> c.id AND found.at < c.created_at
    ORDER BY found.at DESC, found.id
    LIMIT 1
  ) pr ON true
  ORDER BY c.created_at DESC, c.id;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.bid_kp_grown(p_tender uuid, p_docs uuid[], p_priced uuid[], p_skipped uuid[], p_cut timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT EXISTS (SELECT 1 FROM osp_private.bid_vor_files f
                 WHERE f.s3_document_id = ANY (p_skipped) AND f.status = 'ok' AND f.source_version IN ('bid:3', 'bid:4')
                   AND f.parsed_at <= p_cut)
      OR EXISTS (
        SELECT 1 FROM unnest(p_docs) AS d(id)
        WHERE d.id <> ALL (p_priced) AND d.id <> ALL (p_skipped)
          AND EXISTS (SELECT 1 FROM public.s3_documents x WHERE x.id = d.id)
          AND NOT coalesce((SELECT s.separate_at IS NULL OR s.separate_at > p_cut FROM public.tender_supply_sources s
                            WHERE s.tender_id = p_tender AND s.s3_document_id = d.id
                            ORDER BY s.updated_at DESC LIMIT 1), false))
$$;

DROP FUNCTION IF EXISTS osp_private.bid_parser_known(text);

DELETE FROM osp_meta.schema_migrations WHERE name = '20270420_bid_parser_v5';

COMMIT;
