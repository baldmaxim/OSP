-- С 20270420 вместо списка версий тела спрашивают osp_private.bid_parser_known: годится и то и другое.
SELECT CASE WHEN pg_get_functiondef(fn) LIKE '%source_version IN (''bid:3'', ''bid:4'')%'
    OR pg_get_functiondef(fn) LIKE '%bid_parser_known(%'
  THEN 'OK' ELSE 'FAIL' END || ' видимость ' || fn::text
FROM unnest(ARRAY['public.bid_positions(uuid)'::regprocedure, 'public.bid_vor_changes(uuid)'::regprocedure,
  'osp_private.bid_known_positions(uuid,text[])'::regprocedure]) AS t(fn);
