-- Откат сайта не откатывает границу выдачи. Нельзя возвращать прежние тела RPC:
-- старые разборы могут содержать закрытые данные. Для проверки совместимого отката
-- требуем установленную границу на обоих RPC и проверке ключей. Данные не удаляются.
DO $$
BEGIN
  IF EXISTS (SELECT FROM unnest(ARRAY['public.bid_positions(uuid)'::regprocedure,
     'public.bid_vor_changes(uuid)'::regprocedure, 'osp_private.bid_known_positions(uuid,text[])'::regprocedure]) AS t(fn)
     WHERE pg_get_functiondef(fn) NOT LIKE '%source_version IN (''bid:3'', ''bid:4'')%') THEN
    RAISE EXCEPTION 'Требуется восстановить фильтр 20270409 до возврата сайта';
  END IF;
END $$;
