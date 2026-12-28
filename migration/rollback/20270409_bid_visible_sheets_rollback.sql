-- Откат сайта не откатывает границу выдачи. Нельзя возвращать прежние тела RPC:
-- старые разборы могут содержать закрытые данные. Для проверки совместимого отката
-- требуем установленную границу на обоих RPC и проверке ключей. Данные не удаляются.
-- Граница — список версий в теле или, с 20270420, вызов osp_private.bid_parser_known.
DO $$
BEGIN
  IF EXISTS (SELECT FROM unnest(ARRAY['public.bid_positions(uuid)'::regprocedure,
     'public.bid_vor_changes(uuid)'::regprocedure, 'osp_private.bid_known_positions(uuid,text[])'::regprocedure]) AS t(fn)
     WHERE pg_get_functiondef(fn) NOT LIKE '%source_version IN (''bid:3'', ''bid:4'')%'
       AND pg_get_functiondef(fn) NOT LIKE '%bid_parser_known(%') THEN
    RAISE EXCEPTION 'Требуется восстановить фильтр 20270409 до возврата сайта';
  END IF;
END $$;
