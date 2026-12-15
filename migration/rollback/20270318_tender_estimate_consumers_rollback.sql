-- Аварийный откат Э2 (обе базы). Только вместе с откатом Э1, при остановленной записи и
-- до первой сохранённой прежней версии. Если история уже есть — отказ: откат сделал бы её
-- доступной старым потребителям как текущий состав. Нужна исправляющая миграция, а не потеря КП.
-- Данные не удаляем; аддитивные колонки публичного представления остаются пустыми, чтобы
-- не ломать клиент между выкладками. После отката восстановить ещё Э1/клиент по его инструкции.
-- Для Яндекса запуск с application_name=osp:internal и удаление записи schema_migrations
-- по процедуре отката (сам скрипт учёт не меняет).
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rollback$
BEGIN
  IF to_regclass('osp_private.kp_rates_registry_mv') IS NOT NULL
     AND coalesce(current_setting('application_name', true), '') <> 'osp:internal' THEN
    RAISE EXCEPTION 'Для отката Э2 нужна служебная отметка osp:internal (FORCE RLS)';
  END IF;
  LOCK TABLE public.tender_estimate_items IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.tender_estimate_items WHERE superseded_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Есть исторические ВОР с КП: откат Э2 небезопасен';
  END IF;
END
$rollback$;

-- Аддитивные proposal_group_id/import_source не стираем (это связь уже загруженных КП).
-- Общий замок и проверка фактического объекта функции Э1 остаются
-- до штатного отката Э1, который удалит функцию полностью.
DROP FUNCTION IF EXISTS public.tender_proposal_replace(uuid,uuid,text,uuid[],jsonb,date,boolean);

DROP TRIGGER IF EXISTS tender_estimate_archive_guard ON public.tender_estimate_items;
DROP FUNCTION IF EXISTS public.tender_estimate_archive_guard();

DROP TRIGGER IF EXISTS tender_proposal_current_guard ON public.tender_counterparty_proposals;
DROP FUNCTION IF EXISTS public.tender_proposal_current_guard();

-- Для обеих линий используем их прежние определения. SQL в ветке выполняется только
-- в соответствующей базе (закрытая схема Яндекса или публичная Supabase).
DO $rollback$
BEGIN
  IF to_regclass('osp_private.kp_rates_registry_mv') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.contractor_kp_item_open(p_tender uuid, p_item uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path = public, pg_temp
      SET application_name = 'osp:internal'
    AS $$
      SELECT public.bid_tender_open(p_tender) AND EXISTS (
        SELECT 1 FROM public.tender_estimate_items i WHERE i.id = p_item AND i.tender_id = p_tender)
    $$;
    DROP POLICY IF EXISTS portal_contractor_select ON public.tender_estimate_items;
    CREATE POLICY portal_contractor_select ON public.tender_estimate_items FOR SELECT TO PUBLIC
      USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
                  ELSE ((SELECT osp_private.role_in('authenticated')) AND (public.is_my_tender(tender_id))) END);
    DROP POLICY IF EXISTS portal_contractor_select ON public.tender_counterparty_proposals;
    CREATE POLICY portal_contractor_select ON public.tender_counterparty_proposals FOR SELECT TO PUBLIC
      USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
                  ELSE ((SELECT osp_private.role_in('authenticated')) AND (counterparty_id = (SELECT public.current_counterparty_id()))) END);
    DROP POLICY IF EXISTS portal_contractor_delete ON public.tender_counterparty_proposals;
    CREATE POLICY portal_contractor_delete ON public.tender_counterparty_proposals FOR DELETE TO PUBLIC
      USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
                  ELSE ((SELECT osp_private.role_in('authenticated')) AND (counterparty_id = (SELECT public.current_counterparty_id()) AND public.bid_tender_open(tender_id))) END);
    INSERT INTO osp_meta.policy_roles VALUES
      ('public', 'tender_estimate_items', 'portal_contractor_select', ARRAY['authenticated']),
      ('public', 'tender_counterparty_proposals', 'portal_contractor_select', ARRAY['authenticated']),
      ('public', 'tender_counterparty_proposals', 'portal_contractor_delete', ARRAY['authenticated'])
    ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;

    DROP MATERIALIZED VIEW IF EXISTS osp_private.kp_rates_registry_mv_next;
    CREATE MATERIALIZED VIEW osp_private.kp_rates_registry_mv_next AS
    WITH kp AS (
      -- КП из файлов: позиция ВОР (estimate_name — какой ВОР) и файл КП, сохранённый вместе с ценами (окно загрузки КП
      -- пишет файл сразу после цен): того же подрядчика и тендера, с минуты до по 10 минут после, ближайший.
      SELECT p.id AS proposal_id, p.tender_id, p.counterparty_id, p.proposal_date, p.unit_price_materials, p.unit_price_works,
             ei.cost_name, ei.unit, ei.material_consumption, ei.work_volume, ei.estimate_name,
             t.object_id, t.work_description, o.name AS object_name, c.name AS counterparty_name,
             kf.s3_document_id AS source_doc_id, kf.file_name AS source_doc_name
      FROM public.tender_counterparty_proposals p
      JOIN public.tender_estimate_items ei ON ei.id = p.estimate_item_id
      JOIN public.tenders t ON t.id = p.tender_id
      LEFT JOIN public.objects o ON o.id = t.object_id
      LEFT JOIN public.counterparties c ON c.id = p.counterparty_id
      LEFT JOIN LATERAL (
        SELECT f.s3_document_id, d.file_name
        FROM public.tender_proposal_files f
        JOIN public.s3_documents d ON d.id = f.s3_document_id
        WHERE f.tender_id = p.tender_id AND f.counterparty_id = p.counterparty_id AND f.file_kind = 'commercial_proposal'
          AND f.created_at >= p.created_at - interval '1 minute' AND f.created_at <= p.created_at + interval '10 minutes'
        ORDER BY abs(extract(epoch FROM f.created_at - p.created_at)), f.id
        LIMIT 1
      ) kf ON true
    ), entries AS (
      SELECT kp.proposal_id, 'material'::text AS item_type, kp.cost_name AS item_name, kp.unit,
             kp.unit_price_materials AS price, kp.tender_id, kp.counterparty_id, kp.proposal_date, kp.object_id,
             kp.work_description AS tender_desc, kp.object_name, kp.counterparty_name,
             'kp'::text AS source_kind, kp.estimate_name, kp.source_doc_id, kp.source_doc_name
      FROM kp
      WHERE COALESCE(kp.material_consumption, 0::numeric) > 0::numeric AND COALESCE(kp.unit_price_materials, 0::numeric) > 0::numeric
        AND public.kp_norm_name(kp.cost_name) <> ''::text
      UNION ALL
      SELECT kp.proposal_id, 'work'::text, kp.cost_name, kp.unit, kp.unit_price_works, kp.tender_id, kp.counterparty_id,
             kp.proposal_date, kp.object_id, kp.work_description, kp.object_name, kp.counterparty_name,
             'kp'::text, kp.estimate_name, kp.source_doc_id, kp.source_doc_name
      FROM kp
      WHERE COALESCE(kp.work_volume, 0::numeric) > 0::numeric AND COALESCE(kp.unit_price_works, 0::numeric) > 0::numeric
        AND public.kp_norm_name(kp.cost_name) <> ''::text
      UNION ALL
      -- Цены подрядчиков, введённые в кабинете (tender_bid_rates, 20261102), — только завершённого тендера (20261103).
      SELECT b.id, b.kind, b.name, left(b.unit, 50)::character varying(50), b.price, b.tender_id, b.counterparty_id,
             (b.updated_at AT TIME ZONE 'Europe/Moscow')::date, t.object_id, t.work_description, o.name, c.name,
             'site'::text, NULL::text, NULL::uuid, NULL::text
      FROM public.tender_bid_rates b
      JOIN public.tenders t ON t.id = b.tender_id
      LEFT JOIN public.objects o ON o.id = t.object_id
      LEFT JOIN public.counterparties c ON c.id = b.counterparty_id
      WHERE t.status::text = 'Завершен' AND t.deleted_at IS NULL
        AND COALESCE(b.price, 0::numeric) > 0::numeric AND public.kp_norm_name(b.name) <> ''::text
        -- Компания, созданная регистрацией на сайте: только если инженер сделал её участником этого тендера (20261204).
        AND (c.registered_via IS DISTINCT FROM 'self' OR EXISTS (
          SELECT 1 FROM public.tender_counterparties tc WHERE tc.tender_id = b.tender_id AND tc.counterparty_id = b.counterparty_id))
        -- Цена, взятая у снабжения, — не цена подрядчика; заявка отклонена и участником не сделан — его цен в реестре нет (20270301).
        AND b.source <> 'supply'
        AND (NOT EXISTS (SELECT 1 FROM public.tender_bid_requests rq
                         WHERE rq.tender_id = b.tender_id AND rq.counterparty_id = b.counterparty_id AND rq.status = 'rejected')
             OR EXISTS (SELECT 1 FROM public.tender_counterparties tc WHERE tc.tender_id = b.tender_id AND tc.counterparty_id = b.counterparty_id))
    )
    SELECT DISTINCT ON (tender_id, counterparty_id, item_type, (public.kp_norm_name(item_name)), (public.kp_norm_unit(unit::text)))
      md5((((((((tender_id::text || '|'::text) || counterparty_id::text) || '|'::text) || item_type) || '|'::text)
           || public.kp_norm_name(item_name)) || '|'::text) || public.kp_norm_unit(unit::text)) AS id,
      item_type, item_name, unit, price, tender_id, counterparty_id, object_id, tender_desc, object_name, counterparty_name, proposal_date,
      source_kind, estimate_name, source_doc_id, source_doc_name
    FROM entries
    ORDER BY tender_id, counterparty_id, item_type, (public.kp_norm_name(item_name)), (public.kp_norm_unit(unit::text)),
             proposal_date DESC NULLS LAST, proposal_id;

    CREATE UNIQUE INDEX kp_rates_mv_next_id ON osp_private.kp_rates_registry_mv_next USING btree (id);
    CREATE INDEX kp_rates_mv_next_counterparty ON osp_private.kp_rates_registry_mv_next USING btree (counterparty_id);
    CREATE INDEX kp_rates_mv_next_date ON osp_private.kp_rates_registry_mv_next USING btree (proposal_date DESC NULLS LAST);
    CREATE INDEX kp_rates_mv_next_name_trgm ON osp_private.kp_rates_registry_mv_next USING gin (item_name gin_trgm_ops);
    CREATE INDEX kp_rates_mv_next_object ON osp_private.kp_rates_registry_mv_next USING btree (object_id);
    CREATE INDEX kp_rates_mv_next_price ON osp_private.kp_rates_registry_mv_next USING btree (price);
    CREATE INDEX kp_rates_mv_next_tender ON osp_private.kp_rates_registry_mv_next USING btree (tender_id);
    CREATE INDEX kp_rates_mv_next_type_name ON osp_private.kp_rates_registry_mv_next USING btree (item_type, item_name, id);

    -- Представления реестра: материализованное + ручные строки, только читателю реестра.
    -- Прежние колонки — на своих местах и тех же типов (ручные строки приводятся к ним), новые — в конце. Условие
    -- «читатель реестра» — над объединением: так страница читает материализованное по индексу (как в Supabase-варианте).
    CREATE OR REPLACE VIEW public.kp_rates_registry AS
     SELECT u.id, u.item_type, u.item_name, u.unit, u.price, u.tender_id, u.counterparty_id, u.object_id, u.tender_desc,
            u.object_name, u.counterparty_name, u.proposal_date, u.source_kind, u.estimate_name, u.source_doc_id,
            u.source_doc_name, u.source_url, u.manual_id, u.note,
            u.estimate_version_id, u.estimate_version_seq, u.estimate_version_created_at, u.estimate_version_superseded_at
       FROM (SELECT r.id, r.item_type, r.item_name, r.unit, r.price, r.tender_id, r.counterparty_id, r.object_id, r.tender_desc,
                    r.object_name, r.counterparty_name, r.proposal_date, r.source_kind, r.estimate_name, r.source_doc_id,
                    r.source_doc_name, NULL::text AS source_url, NULL::uuid AS manual_id, NULL::text AS note,
                    NULL::uuid AS estimate_version_id, NULL::integer AS estimate_version_seq,
                    NULL::timestamptz AS estimate_version_created_at, NULL::timestamptz AS estimate_version_superseded_at
               FROM osp_private.kp_rates_registry_mv_next r
             UNION ALL
             SELECT f.id, f.item_type, f.item_name, f.unit::character varying(50), f.price::numeric(15,2), f.tender_id,
                    f.counterparty_id, f.object_id, f.tender_desc, f.object_name::character varying(255), f.counterparty_name,
                    f.proposal_date, f.source_kind, f.estimate_name, f.source_doc_id, f.source_doc_name, f.source_url,
                    f.manual_id, f.note, NULL::uuid, NULL::integer, NULL::timestamptz, NULL::timestamptz
               FROM osp_private.view_kp_manual_rates() f) u
      WHERE (SELECT public.osp_registry_reader());
    CREATE OR REPLACE VIEW public.kp_rates_registry_filter_tenders AS
     SELECT DISTINCT x.tender_id, x.tender_desc, x.object_id
       FROM (SELECT r.tender_id, r.tender_desc, r.object_id FROM osp_private.kp_rates_registry_mv_next r
             UNION SELECT f.tender_id, f.tender_desc, f.object_id FROM osp_private.view_kp_manual_rates() f) x
      WHERE x.tender_id IS NOT NULL AND COALESCE(x.tender_desc, ''::text) <> ''::text AND (SELECT public.osp_registry_reader());
    CREATE OR REPLACE VIEW public.kp_rates_registry_units AS
     SELECT DISTINCT x.unit
       FROM (SELECT r.unit FROM osp_private.kp_rates_registry_mv_next r
             UNION SELECT f.unit::character varying(50) FROM osp_private.view_kp_manual_rates() f) x
      WHERE x.unit IS NOT NULL AND x.unit::text <> ''::text AND (SELECT public.osp_registry_reader());

    -- Прежнее представление — прочь, новое получает его имя и имена индексов: refresh_rates_registry() обращается к
    -- нему по имени (пересчёт без блокировки чтения — по уникальному индексу idx_kp_rates_mv_id).
    DROP MATERIALIZED VIEW IF EXISTS osp_private.kp_rates_registry_mv;
    ALTER MATERIALIZED VIEW osp_private.kp_rates_registry_mv_next RENAME TO kp_rates_registry_mv;
    ALTER INDEX osp_private.kp_rates_mv_next_id RENAME TO idx_kp_rates_mv_id;
    ALTER INDEX osp_private.kp_rates_mv_next_counterparty RENAME TO idx_kp_rates_mv_counterparty;
    ALTER INDEX osp_private.kp_rates_mv_next_date RENAME TO idx_kp_rates_mv_date;
    ALTER INDEX osp_private.kp_rates_mv_next_name_trgm RENAME TO idx_kp_rates_mv_name_trgm;
    ALTER INDEX osp_private.kp_rates_mv_next_object RENAME TO idx_kp_rates_mv_object;
    ALTER INDEX osp_private.kp_rates_mv_next_price RENAME TO idx_kp_rates_mv_price;
    ALTER INDEX osp_private.kp_rates_mv_next_tender RENAME TO idx_kp_rates_mv_tender;
    ALTER INDEX osp_private.kp_rates_mv_next_type_name RENAME TO idx_kp_rates_mv_type_name;
    COMMENT ON MATERIALIZED VIEW osp_private.kp_rates_registry_mv IS 'Реестр расценок из КП подрядчиков (с ВОР и файлом КП) и цен с сайта завершённых тендеров (без цен снабжения и отклонённых заявок; дедуп по DISTINCT ON). Обновляется refresh_rates_registry()';
    COMMENT ON VIEW public.kp_rates_registry IS 'Реестр «Расценки от подрядчиков (КП)»: материализованное представление и расценки, добавленные вручную (kp_manual_rates), — читателю реестра';


    DROP FUNCTION IF EXISTS public.kp_rates_lookup(text[], text);
    CREATE OR REPLACE FUNCTION public.kp_rates_lookup(p_names text[], p_kind text DEFAULT NULL)
      RETURNS TABLE (idx integer, id text, item_type text, item_name text, unit text, price numeric, tender_id uuid,
                     counterparty_id uuid, object_id uuid, tender_desc text, object_name text, counterparty_name text,
                     proposal_date date, source_kind text, estimate_name text, source_doc_id uuid, source_doc_name text,
                     source_url text, manual_id uuid, sim real)
      LANGUAGE plpgsql STABLE
      SET search_path = public, pg_temp
      SET pg_trgm.similarity_threshold = '0.3'
      SET pg_trgm.word_similarity_threshold = '0.6'
    AS $$
    DECLARE
      v_n integer := coalesce(array_length(p_names, 1), 0);
      v_name text;
    BEGIN
      IF v_n > 300 THEN
        RAISE EXCEPTION 'За один раз — не больше 300 наименований' USING ERRCODE = '22023';
      END IF;
      IF p_kind IS NOT NULL AND p_kind NOT IN ('material', 'work') THEN
        RAISE EXCEPTION 'Вид расценки — material или work' USING ERRCODE = '22023';
      END IF;
      FOR i IN 1..v_n LOOP
        v_name := left(btrim(regexp_replace(coalesce(p_names[i], ''), '\s+', ' ', 'g')), 300);
        CONTINUE WHEN char_length(v_name) < 2;
        RETURN QUERY
          SELECT i, r.id, r.item_type, r.item_name, r.unit::text, r.price, r.tender_id, r.counterparty_id, r.object_id,
                 r.tender_desc, r.object_name::text, r.counterparty_name, r.proposal_date, r.source_kind, r.estimate_name,
                 r.source_doc_id, r.source_doc_name, r.source_url, r.manual_id,
                 greatest(similarity(r.item_name, v_name), word_similarity(v_name, r.item_name) * 0.9)::real
          FROM public.kp_rates_registry r
          WHERE (r.item_name % v_name OR v_name <% r.item_name)
            AND (p_kind IS NULL OR r.item_type = p_kind)
          ORDER BY 20 DESC, r.proposal_date DESC NULLS LAST, r.id
          LIMIT 60;
      END LOOP;
    END
    $$;
    COMMENT ON FUNCTION public.kp_rates_lookup(text[], text) IS
      'Похожие расценки реестра КП для строк файла (окно «Проверить по файлу»): до 60 на наименование, права вызывающего';
  ELSE
    CREATE OR REPLACE FUNCTION public.contractor_kp_item_open(p_tender uuid, p_item uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path = public, pg_temp
    AS $$
      SELECT public.bid_tender_open(p_tender) AND EXISTS (
        SELECT 1 FROM public.tender_estimate_items i WHERE i.id = p_item AND i.tender_id = p_tender)
    $$;
    DROP POLICY IF EXISTS portal_contractor_select ON public.tender_estimate_items;
    CREATE POLICY portal_contractor_select ON public.tender_estimate_items FOR SELECT TO authenticated
      USING (public.is_my_tender(tender_id));
    DROP POLICY IF EXISTS portal_contractor_select ON public.tender_counterparty_proposals;
    CREATE POLICY portal_contractor_select ON public.tender_counterparty_proposals FOR SELECT TO authenticated
      USING (counterparty_id = (SELECT public.current_counterparty_id()));
    DROP POLICY IF EXISTS portal_contractor_delete ON public.tender_counterparty_proposals;
    CREATE POLICY portal_contractor_delete ON public.tender_counterparty_proposals FOR DELETE TO authenticated
      USING (counterparty_id = (SELECT public.current_counterparty_id()) AND public.bid_tender_open(tender_id));

    DROP MATERIALIZED VIEW IF EXISTS public.kp_rates_registry_mv_next;
    CREATE MATERIALIZED VIEW public.kp_rates_registry_mv_next AS
    WITH kp AS (
      -- КП из файлов: позиция ВОР (estimate_name — какой ВОР) и файл КП, сохранённый вместе с ценами (окно загрузки КП
      -- пишет файл сразу после цен): того же подрядчика и тендера, с минуты до по 10 минут после, ближайший.
      SELECT p.id AS proposal_id, p.tender_id, p.counterparty_id, p.proposal_date, p.unit_price_materials, p.unit_price_works,
             ei.cost_name, ei.unit, ei.material_consumption, ei.work_volume, ei.estimate_name,
             t.object_id, t.work_description, o.name AS object_name, c.name AS counterparty_name,
             kf.s3_document_id AS source_doc_id, kf.file_name AS source_doc_name
      FROM public.tender_counterparty_proposals p
      JOIN public.tender_estimate_items ei ON ei.id = p.estimate_item_id
      JOIN public.tenders t ON t.id = p.tender_id
      LEFT JOIN public.objects o ON o.id = t.object_id
      LEFT JOIN public.counterparties c ON c.id = p.counterparty_id
      LEFT JOIN LATERAL (
        SELECT f.s3_document_id, d.file_name
        FROM public.tender_proposal_files f
        JOIN public.s3_documents d ON d.id = f.s3_document_id
        WHERE f.tender_id = p.tender_id AND f.counterparty_id = p.counterparty_id AND f.file_kind = 'commercial_proposal'
          AND f.created_at >= p.created_at - interval '1 minute' AND f.created_at <= p.created_at + interval '10 minutes'
        ORDER BY abs(extract(epoch FROM f.created_at - p.created_at)), f.id
        LIMIT 1
      ) kf ON true
    ), entries AS (
      SELECT kp.proposal_id, 'material'::text AS item_type, kp.cost_name AS item_name, kp.unit,
             kp.unit_price_materials AS price, kp.tender_id, kp.counterparty_id, kp.proposal_date, kp.object_id,
             kp.work_description AS tender_desc, kp.object_name, kp.counterparty_name,
             'kp'::text AS source_kind, kp.estimate_name, kp.source_doc_id, kp.source_doc_name
      FROM kp
      WHERE COALESCE(kp.material_consumption, 0::numeric) > 0::numeric AND COALESCE(kp.unit_price_materials, 0::numeric) > 0::numeric
        AND public.kp_norm_name(kp.cost_name) <> ''::text
      UNION ALL
      SELECT kp.proposal_id, 'work'::text, kp.cost_name, kp.unit, kp.unit_price_works, kp.tender_id, kp.counterparty_id,
             kp.proposal_date, kp.object_id, kp.work_description, kp.object_name, kp.counterparty_name,
             'kp'::text, kp.estimate_name, kp.source_doc_id, kp.source_doc_name
      FROM kp
      WHERE COALESCE(kp.work_volume, 0::numeric) > 0::numeric AND COALESCE(kp.unit_price_works, 0::numeric) > 0::numeric
        AND public.kp_norm_name(kp.cost_name) <> ''::text
      UNION ALL
      -- Цены подрядчиков, введённые в кабинете (tender_bid_rates, 20261102), — только завершённого тендера (20261103).
      SELECT b.id, b.kind, b.name, left(b.unit, 50)::character varying(50), b.price, b.tender_id, b.counterparty_id,
             (b.updated_at AT TIME ZONE 'Europe/Moscow')::date, t.object_id, t.work_description, o.name, c.name,
             'site'::text, NULL::text, NULL::uuid, NULL::text
      FROM public.tender_bid_rates b
      JOIN public.tenders t ON t.id = b.tender_id
      LEFT JOIN public.objects o ON o.id = t.object_id
      LEFT JOIN public.counterparties c ON c.id = b.counterparty_id
      WHERE t.status::text = 'Завершен' AND t.deleted_at IS NULL
        AND COALESCE(b.price, 0::numeric) > 0::numeric AND public.kp_norm_name(b.name) <> ''::text
    )
    SELECT DISTINCT ON (tender_id, counterparty_id, item_type, (public.kp_norm_name(item_name)), (public.kp_norm_unit(unit::text)))
      md5((((((((tender_id::text || '|'::text) || counterparty_id::text) || '|'::text) || item_type) || '|'::text)
           || public.kp_norm_name(item_name)) || '|'::text) || public.kp_norm_unit(unit::text)) AS id,
      item_type, item_name, unit, price, tender_id, counterparty_id, object_id, tender_desc, object_name, counterparty_name, proposal_date,
      source_kind, estimate_name, source_doc_id, source_doc_name
    FROM entries
    ORDER BY tender_id, counterparty_id, item_type, (public.kp_norm_name(item_name)), (public.kp_norm_unit(unit::text)),
             proposal_date DESC NULLS LAST, proposal_id;

    CREATE UNIQUE INDEX kp_rates_mv_next_id ON public.kp_rates_registry_mv_next USING btree (id);
    CREATE INDEX kp_rates_mv_next_counterparty ON public.kp_rates_registry_mv_next USING btree (counterparty_id);
    CREATE INDEX kp_rates_mv_next_date ON public.kp_rates_registry_mv_next USING btree (proposal_date DESC NULLS LAST);
    CREATE INDEX kp_rates_mv_next_name_trgm ON public.kp_rates_registry_mv_next USING gin (item_name gin_trgm_ops);
    CREATE INDEX kp_rates_mv_next_object ON public.kp_rates_registry_mv_next USING btree (object_id);
    CREATE INDEX kp_rates_mv_next_price ON public.kp_rates_registry_mv_next USING btree (price);
    CREATE INDEX kp_rates_mv_next_tender ON public.kp_rates_registry_mv_next USING btree (tender_id);
    CREATE INDEX kp_rates_mv_next_type_name ON public.kp_rates_registry_mv_next USING btree (item_type, item_name, id);

    -- ── 3. Представления реестра: материализованное + ручные строки, только читателю реестра ───────────
    -- Прежние колонки — на своих местах и тех же типов, новые — в конце. Объект ручной строки — свой, иначе объект тендера.
    -- Условие «читатель реестра» — над объединением, а не в каждой части: так страница реестра (сортировка по
    -- наименованию, по 100 строк) читает материализованное по индексу и сливает с ручными строками (Merge Append); с
    -- условием в каждой части планировщик сортировал весь вид расценки (на копии прода 15.10 — 33 мс вместо 1,7 мс).
    CREATE OR REPLACE VIEW public.kp_rates_registry AS
     SELECT u.id, u.item_type, u.item_name, u.unit, u.price, u.tender_id, u.counterparty_id, u.object_id, u.tender_desc,
            u.object_name, u.counterparty_name, u.proposal_date, u.source_kind, u.estimate_name, u.source_doc_id,
            u.source_doc_name, u.source_url, u.manual_id, u.note,
            u.estimate_version_id, u.estimate_version_seq, u.estimate_version_created_at, u.estimate_version_superseded_at
       FROM (SELECT r.id, r.item_type, r.item_name, r.unit, r.price, r.tender_id, r.counterparty_id, r.object_id, r.tender_desc,
                    r.object_name, r.counterparty_name, r.proposal_date, r.source_kind, r.estimate_name, r.source_doc_id,
                    r.source_doc_name, NULL::text AS source_url, NULL::uuid AS manual_id, NULL::text AS note,
                    NULL::uuid AS estimate_version_id, NULL::integer AS estimate_version_seq,
                    NULL::timestamptz AS estimate_version_created_at, NULL::timestamptz AS estimate_version_superseded_at
               FROM public.kp_rates_registry_mv_next r
             UNION ALL
             SELECT md5('manual|' || m.id::text), m.item_type, m.item_name, m.unit, m.price, m.tender_id, m.counterparty_id,
                    coalesce(m.object_id, t.object_id), t.work_description, o.name, c.name, m.rate_date, 'manual'::text, NULL::text,
                    m.s3_document_id, d.file_name, m.doc_url, m.id, m.note, NULL::uuid, NULL::integer, NULL::timestamptz, NULL::timestamptz
               FROM public.kp_manual_rates m
               LEFT JOIN public.tenders t ON t.id = m.tender_id
               LEFT JOIN public.objects o ON o.id = coalesce(m.object_id, t.object_id)
               LEFT JOIN public.counterparties c ON c.id = m.counterparty_id
               LEFT JOIN public.s3_documents d ON d.id = m.s3_document_id) u
      WHERE (SELECT public.osp_registry_reader());
    CREATE OR REPLACE VIEW public.kp_rates_registry_filter_counterparties AS
     SELECT DISTINCT x.counterparty_id, c.name AS counterparty_name
       FROM (SELECT r.counterparty_id FROM public.kp_rates_registry_mv_next r
             UNION SELECT m.counterparty_id FROM public.kp_manual_rates m) x
       JOIN public.counterparties c ON c.id = x.counterparty_id
      WHERE x.counterparty_id IS NOT NULL AND (SELECT public.osp_registry_reader());
    CREATE OR REPLACE VIEW public.kp_rates_registry_filter_objects AS
     SELECT DISTINCT x.object_id, o.name AS object_name
       FROM (SELECT r.object_id FROM public.kp_rates_registry_mv_next r
             UNION SELECT coalesce(m.object_id, t.object_id) FROM public.kp_manual_rates m LEFT JOIN public.tenders t ON t.id = m.tender_id) x
       JOIN public.objects o ON o.id = x.object_id
      WHERE x.object_id IS NOT NULL AND (SELECT public.osp_registry_reader());
    CREATE OR REPLACE VIEW public.kp_rates_registry_filter_tenders AS
     SELECT DISTINCT x.tender_id, x.tender_desc, x.object_id
       FROM (SELECT r.tender_id, r.tender_desc, r.object_id FROM public.kp_rates_registry_mv_next r
             UNION SELECT t.id, t.work_description, t.object_id FROM public.kp_manual_rates m JOIN public.tenders t ON t.id = m.tender_id) x
      WHERE x.tender_id IS NOT NULL AND COALESCE(x.tender_desc, ''::text) <> ''::text AND (SELECT public.osp_registry_reader());
    CREATE OR REPLACE VIEW public.kp_rates_registry_units AS
     SELECT DISTINCT x.unit
       FROM (SELECT r.unit FROM public.kp_rates_registry_mv_next r UNION SELECT m.unit FROM public.kp_manual_rates m) x
      WHERE x.unit IS NOT NULL AND x.unit::text <> ''::text AND (SELECT public.osp_registry_reader());

    -- Прежнее представление — прочь, новое получает его имя и имена индексов: refresh_rates_registry() обращается к
    -- нему по имени (REFRESH … CONCURRENTLY — по уникальному индексу idx_kp_rates_mv_id).
    DROP MATERIALIZED VIEW IF EXISTS public.kp_rates_registry_mv;
    ALTER MATERIALIZED VIEW public.kp_rates_registry_mv_next RENAME TO kp_rates_registry_mv;
    ALTER INDEX public.kp_rates_mv_next_id RENAME TO idx_kp_rates_mv_id;
    ALTER INDEX public.kp_rates_mv_next_counterparty RENAME TO idx_kp_rates_mv_counterparty;
    ALTER INDEX public.kp_rates_mv_next_date RENAME TO idx_kp_rates_mv_date;
    ALTER INDEX public.kp_rates_mv_next_name_trgm RENAME TO idx_kp_rates_mv_name_trgm;
    ALTER INDEX public.kp_rates_mv_next_object RENAME TO idx_kp_rates_mv_object;
    ALTER INDEX public.kp_rates_mv_next_price RENAME TO idx_kp_rates_mv_price;
    ALTER INDEX public.kp_rates_mv_next_tender RENAME TO idx_kp_rates_mv_tender;
    ALTER INDEX public.kp_rates_mv_next_type_name RENAME TO idx_kp_rates_mv_type_name;
    COMMENT ON MATERIALIZED VIEW public.kp_rates_registry_mv IS 'Реестр расценок из КП подрядчиков (с ВОР и файлом КП) и цен с сайта завершённых тендеров (дедуп по DISTINCT ON). Обновляется refresh_rates_registry()';
    COMMENT ON VIEW public.kp_rates_registry IS 'Реестр «Расценки от подрядчиков (КП)»: материализованное представление и расценки, добавленные вручную (kp_manual_rates), — читателю реестра';

    -- Права (20261013, Р2d): само представление — только служебному ключу, представления реестра — как были.
    REVOKE ALL ON public.kp_rates_registry_mv FROM PUBLIC, anon, authenticated, service_role;
    GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.kp_rates_registry_mv TO service_role;


    DROP FUNCTION IF EXISTS public.kp_rates_lookup(text[], text);
    CREATE OR REPLACE FUNCTION public.kp_rates_lookup(p_names text[], p_kind text DEFAULT NULL)
      RETURNS TABLE (idx integer, id text, item_type text, item_name text, unit text, price numeric, tender_id uuid,
                     counterparty_id uuid, object_id uuid, tender_desc text, object_name text, counterparty_name text,
                     proposal_date date, source_kind text, estimate_name text, source_doc_id uuid, source_doc_name text,
                     source_url text, manual_id uuid, sim real)
      LANGUAGE plpgsql STABLE
      SET search_path = public, extensions, pg_temp
      SET pg_trgm.similarity_threshold = '0.3'
      SET pg_trgm.word_similarity_threshold = '0.6'
    AS $$
    DECLARE
      v_n integer := coalesce(array_length(p_names, 1), 0);
      v_name text;
    BEGIN
      IF v_n > 300 THEN
        RAISE EXCEPTION 'За один раз — не больше 300 наименований' USING ERRCODE = '22023';
      END IF;
      IF p_kind IS NOT NULL AND p_kind NOT IN ('material', 'work') THEN
        RAISE EXCEPTION 'Вид расценки — material или work' USING ERRCODE = '22023';
      END IF;
      FOR i IN 1..v_n LOOP
        v_name := left(btrim(regexp_replace(coalesce(p_names[i], ''), '\s+', ' ', 'g')), 300);
        CONTINUE WHEN char_length(v_name) < 2;
        RETURN QUERY
          SELECT i, r.id, r.item_type, r.item_name, r.unit::text, r.price, r.tender_id, r.counterparty_id, r.object_id,
                 r.tender_desc, r.object_name::text, r.counterparty_name, r.proposal_date, r.source_kind, r.estimate_name,
                 r.source_doc_id, r.source_doc_name, r.source_url, r.manual_id,
                 greatest(similarity(r.item_name, v_name), word_similarity(v_name, r.item_name) * 0.9)::real
          FROM public.kp_rates_registry r
          WHERE (r.item_name % v_name OR v_name <% r.item_name)
            AND (p_kind IS NULL OR r.item_type = p_kind)
          ORDER BY 20 DESC, r.proposal_date DESC NULLS LAST, r.id
          LIMIT 60;
      END LOOP;
    END
    $$;
    COMMENT ON FUNCTION public.kp_rates_lookup(text[], text) IS
      'Похожие расценки реестра КП для строк файла (окно «Проверить по файлу»): до 60 на наименование, права вызывающего';
    REVOKE ALL ON FUNCTION public.kp_rates_lookup(text[], text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.kp_rates_lookup(text[], text) TO authenticated, service_role;
  END IF;
END
$rollback$;
COMMIT;

NOTIFY pgrst, 'reload schema';
