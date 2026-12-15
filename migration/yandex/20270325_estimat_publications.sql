-- Э8. Неизменяемые факты публикации, загрузка выпуска во вкладку ВОР,
-- отметка оснований КП. Только Яндекс; прежний файл остаётся обычным
-- документом, новая публикация даёт новую версию файла, но не новый выпуск.
DO $$
BEGIN
  IF to_regclass('osp_private.estimat_vor_releases') IS NULL
     OR to_regclass('public.tender_estimate_versions') IS NULL
     OR to_regprocedure('osp_private.estimat_release_replay(uuid,text,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.tender_proposal_replace(uuid,uuid,text,uuid[],jsonb,date,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Э8 требует версий ВОР, живых связей, готовых выпусков и атомарной загрузки КП';
  END IF;
END
$$;

-- Яндекс: внутренняя загрузка выпуска во вкладку ВОР не является
-- публикацией участнику. Даже после публикации подрядчик получает только
-- обычный опубликованный файл, а не live W строки/UUID и КП на них.
CREATE OR REPLACE FUNCTION osp_private.estimat_contractor_manual_version(p_version uuid,p_tender uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
  SELECT EXISTS(SELECT 1 FROM public.tender_estimate_versions v
    WHERE v.id=p_version AND v.tender_id=p_tender AND v.source IN ('legacy','manual_import'))
$$;
CREATE OR REPLACE FUNCTION public.contractor_kp_item_open(p_tender uuid,p_item uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=public,pg_temp SET application_name='osp:internal'
AS $$
  SELECT public.bid_tender_open(p_tender) AND EXISTS(
    SELECT 1 FROM public.tender_estimate_items i
    WHERE i.id=p_item AND i.tender_id=p_tender AND i.superseded_at IS NULL
      AND osp_private.estimat_contractor_manual_version(i.version_id,i.tender_id))
$$;
DROP POLICY IF EXISTS portal_contractor_select ON public.tender_estimate_items;
CREATE POLICY portal_contractor_select ON public.tender_estimate_items FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
    ELSE ((SELECT osp_private.role_in('authenticated')) AND superseded_at IS NULL AND public.is_my_tender(tender_id)
      AND osp_private.estimat_contractor_manual_version(version_id,tender_id)) END);
DROP POLICY IF EXISTS portal_contractor_select ON public.tender_counterparty_proposals;
CREATE POLICY portal_contractor_select ON public.tender_counterparty_proposals FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
    ELSE ((SELECT osp_private.role_in('authenticated')) AND counterparty_id=(SELECT public.current_counterparty_id())
      AND EXISTS(SELECT 1 FROM public.tender_estimate_items i
        WHERE i.id=tender_counterparty_proposals.estimate_item_id AND i.tender_id=tender_counterparty_proposals.tender_id
          AND i.superseded_at IS NULL AND osp_private.estimat_contractor_manual_version(i.version_id,i.tender_id))) END);
-- Вставка/удаление прежнего КП используют тот же helper, не расширяем
-- шлюз и не меняем старый Supabase. Политика вставки остаётся прежней.
DROP POLICY IF EXISTS portal_contractor_delete ON public.tender_counterparty_proposals;
CREATE POLICY portal_contractor_delete ON public.tender_counterparty_proposals FOR DELETE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
    ELSE ((SELECT osp_private.role_in('authenticated')) AND counterparty_id=(SELECT public.current_counterparty_id())
      AND public.contractor_kp_item_open(tender_id,estimate_item_id)) END);

CREATE TABLE IF NOT EXISTS osp_private.estimat_vor_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL,
  slot_id uuid NOT NULL,
  release_id uuid NOT NULL,
  -- Исторический факт остаётся, даже если обычный документ впоследствии удалён.
  s3_document_id uuid NOT NULL UNIQUE,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (slot_id,tender_id) REFERENCES osp_private.tender_vor_slots(id,tender_id) ON DELETE CASCADE,
  FOREIGN KEY (slot_id,release_id) REFERENCES osp_private.estimat_vor_releases(slot_id,id) ON DELETE CASCADE,
  UNIQUE(id,tender_id,slot_id,release_id,s3_document_id)
);
CREATE INDEX IF NOT EXISTS estimat_vor_publications_release_idx ON osp_private.estimat_vor_publications(release_id,published_at,id);
CREATE INDEX IF NOT EXISTS estimat_vor_publications_slot_idx ON osp_private.estimat_vor_publications(slot_id);

CREATE TABLE IF NOT EXISTS osp_private.estimat_publication_objects (
  document_id uuid PRIMARY KEY,
  tender_id uuid NOT NULL,
  slot_id uuid NOT NULL,
  release_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  safe_file_name text NOT NULL CHECK (safe_file_name ~ '^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$'),
  s3_key text NOT NULL UNIQUE CHECK (s3_key='tenders/'||tender_id::text||'/'||document_id::text||'-'||safe_file_name),
  lease_until timestamptz NOT NULL,
  next_due_at timestamptz NOT NULL,
  retain_until timestamptz NOT NULL,
  CHECK (retain_until>=lease_until)
);
CREATE INDEX IF NOT EXISTS estimat_publication_objects_due_idx ON osp_private.estimat_publication_objects(next_due_at,document_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['estimat_vor_publications','estimat_publication_objects'] LOOP
    EXECUTE format('ALTER TABLE osp_private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE osp_private.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS osp_internal ON osp_private.%I',t);
    EXECUTE format('CREATE POLICY osp_internal ON osp_private.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))',t);
  END LOOP;
END
$$;

-- Старое первое опубликование — тоже факт, даже если обычный файл удалён.
-- На повторном применении старые данные не перезаписываем.
DROP TRIGGER IF EXISTS estimat_publication_guard ON osp_private.estimat_vor_publications;
INSERT INTO osp_private.estimat_vor_publications(tender_id,slot_id,release_id,s3_document_id,published_by,published_at)
SELECT s.tender_id,r.slot_id,r.id,r.s3_document_id,r.published_by,r.published_at
FROM osp_private.estimat_vor_releases r JOIN osp_private.tender_vor_slots s ON s.id=r.slot_id
WHERE r.published_at IS NOT NULL
ON CONFLICT (s3_document_id) DO NOTHING;

CREATE OR REPLACE FUNCTION osp_private.estimat_publication_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM osp_private.estimat_vor_releases WHERE id=OLD.release_id)
      OR NOT EXISTS(SELECT 1 FROM osp_private.tender_vor_slots WHERE id=OLD.slot_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Факт публикации неизменяем' USING ERRCODE='23514';
  ELSIF TG_OP='UPDATE' THEN
    RAISE EXCEPTION 'Факт публикации неизменяем' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM osp_private.estimat_vor_releases r
    JOIN osp_private.tender_vor_slots s ON s.id=r.slot_id
    JOIN osp_private.estimat_vor_links l ON l.id=r.link_id AND l.last_release_id=r.id AND l.state='active'
    JOIN public.s3_documents d ON d.id=NEW.s3_document_id
    WHERE r.id=NEW.release_id AND r.slot_id=NEW.slot_id AND s.tender_id=NEW.tender_id
      AND r.status='ready' AND r.publication_checked AND r.publication_error IS NULL
      AND r.published_at IS NOT NULL AND d.owner_type='tender' AND d.owner_id=s.tender_id
      AND d.doc_category='vor_statement' AND d.version_group_id=s.version_group_id
      AND d.sha256=r.file_sha256 AND d.size_bytes=r.file_size AND d.content_etag IS NOT NULL
      AND d.s3_key LIKE 'tenders/'||s.tender_id::text||'/'||d.id::text||'-%'
      AND d.uploaded_by=NEW.published_by AND NEW.published_by=auth.uid()
      AND NEW.published_at>=r.created_at
      AND d.id=(SELECT cd.document_id FROM osp_private.estimat_slot_current_document cd WHERE cd.slot_id=s.id)) THEN
    RAISE EXCEPTION 'Факт публикации требует готовой совместимой книги и обычного файла своего слота' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER estimat_publication_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_vor_publications
FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_publication_guard();

-- Имя ВОР вкладки закрепляется за одним слотом, не за исторической связью.
CREATE UNIQUE INDEX IF NOT EXISTS estimat_slot_estimate_name_key
ON osp_private.tender_vor_slots(tender_id,estimate_name) WHERE estimate_name IS NOT NULL;

CREATE OR REPLACE FUNCTION osp_private.estimat_slot_estimate_name_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF OLD.estimate_name IS NOT NULL AND NEW.estimate_name IS DISTINCT FROM OLD.estimate_name THEN
    RAISE EXCEPTION 'Имя сметы слота закреплено при первой загрузке' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_slot_estimate_name_guard ON osp_private.tender_vor_slots;
CREATE TRIGGER estimat_slot_estimate_name_guard BEFORE UPDATE OF estimate_name ON osp_private.tender_vor_slots
FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_slot_estimate_name_guard();

ALTER TABLE osp_private.estimat_kp_basis ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE osp_private.estimat_kp_basis ADD COLUMN IF NOT EXISTS proposal_group_id uuid;
ALTER TABLE osp_private.estimat_kp_basis ADD COLUMN IF NOT EXISTS publication_id uuid;
ALTER TABLE osp_private.estimat_kp_basis ADD COLUMN IF NOT EXISTS s3_document_id uuid;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='osp_private.estimat_kp_basis'::regclass
    AND c.contype='p' AND pg_get_constraintdef(c.oid)<>'PRIMARY KEY (id)') THEN
    ALTER TABLE osp_private.estimat_kp_basis DROP CONSTRAINT estimat_kp_basis_pkey;
    ALTER TABLE osp_private.estimat_kp_basis ADD PRIMARY KEY(id);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='osp_private.estimat_kp_basis'::regclass AND conname='estimat_kp_publication_fk') THEN
    ALTER TABLE osp_private.estimat_kp_basis ADD CONSTRAINT estimat_kp_publication_fk
      FOREIGN KEY(publication_id,tender_id,slot_id,release_id,s3_document_id)
      REFERENCES osp_private.estimat_vor_publications(id,tender_id,slot_id,release_id,s3_document_id) ON DELETE CASCADE;
    ALTER TABLE osp_private.estimat_kp_basis ADD CONSTRAINT estimat_kp_publication_check CHECK (
      (proposal_group_id IS NULL AND publication_id IS NULL AND s3_document_id IS NULL)
      OR (proposal_group_id IS NOT NULL AND publication_id IS NOT NULL AND s3_document_id IS NOT NULL AND source='staff_upload'));
  END IF;
END
$$;
CREATE UNIQUE INDEX IF NOT EXISTS estimat_kp_basis_legacy_key
ON osp_private.estimat_kp_basis(tender_id,counterparty_id,slot_id,release_id,source) WHERE proposal_group_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS estimat_kp_basis_group_key
ON osp_private.estimat_kp_basis(tender_id,counterparty_id,slot_id,proposal_group_id) WHERE proposal_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS estimat_kp_basis_publication_idx ON osp_private.estimat_kp_basis(publication_id);

-- Та же текущая книга группы, что у bid_vor_superseded, включая 'vor'.
-- Не выводим max(seq) или последнюю дату публикации: после обычной ручной
-- загрузки текущая книга может не соответствовать вообще ни одному выпуску.
CREATE OR REPLACE VIEW osp_private.estimat_slot_current_document WITH (security_invoker=true) AS
SELECT s.id AS slot_id,s.tender_id,d.id AS document_id,p.id AS publication_id,p.release_id,p.published_at
FROM osp_private.tender_vor_slots s
LEFT JOIN LATERAL (
  SELECT x.id FROM public.s3_documents x WHERE x.owner_type='tender' AND x.owner_id=s.tender_id
    AND x.version_group_id=s.version_group_id AND x.doc_category IN ('vor','vor_statement')
    AND x.file_name ~* '\.(xlsx|xlsm|xls)$' ORDER BY x.created_at DESC,x.id DESC LIMIT 1
) d ON true
LEFT JOIN osp_private.estimat_vor_publications p ON p.s3_document_id=d.id AND p.slot_id=s.id;

-- Два коротких реестра обычных идентификаторов. Документ помнит
-- фактическую линию после DELETE; список помнит последний документ при
-- FK SET NULL. Никаких цен, состава или идентификаторов EstiMat.
-- Не связываем FK списка со слотом: избегаем встречных замков W/publish.
CREATE UNIQUE INDEX IF NOT EXISTS estimat_supply_source_tender_key
  ON public.tender_supply_sources(id,tender_id);
CREATE TABLE IF NOT EXISTS osp_private.estimat_supply_doc_lineage (
  document_id uuid PRIMARY KEY,
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  group_id uuid NOT NULL
);
CREATE INDEX IF NOT EXISTS estimat_supply_doc_lineage_group_idx
  ON osp_private.estimat_supply_doc_lineage(tender_id,group_id,document_id);
CREATE TABLE IF NOT EXISTS osp_private.estimat_supply_source_lineage (
  source_id uuid PRIMARY KEY,
  tender_id uuid NOT NULL,
  document_id uuid NOT NULL,
  FOREIGN KEY(source_id,tender_id) REFERENCES public.tender_supply_sources(id,tender_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS estimat_supply_source_lineage_doc_idx
  ON osp_private.estimat_supply_source_lineage(tender_id,document_id);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['estimat_supply_doc_lineage','estimat_supply_source_lineage'] LOOP
    EXECUTE format('ALTER TABLE osp_private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE osp_private.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS osp_internal ON osp_private.%I',t);
    EXECUTE format('CREATE POLICY osp_internal ON osp_private.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))',t);
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_supply_doc_lineage_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  -- Смена владельца/категории/группы — изменение факта, не удаление.
  IF TG_OP='UPDATE' AND OLD.id IS DISTINCT FROM NEW.id THEN
    DELETE FROM osp_private.estimat_supply_doc_lineage WHERE document_id=OLD.id;
  END IF;
  IF NEW.owner_type='tender' AND NEW.doc_category IN ('vor','vor_statement')
    AND NEW.file_name ~* '\.(xlsx|xlsm|xls)$'
    AND EXISTS(SELECT 1 FROM public.tenders WHERE id=NEW.owner_id) THEN
    INSERT INTO osp_private.estimat_supply_doc_lineage(document_id,tender_id,group_id)
      VALUES(NEW.id,NEW.owner_id,coalesce(NEW.version_group_id,NEW.id))
      ON CONFLICT (document_id) DO UPDATE SET tender_id=excluded.tender_id,group_id=excluded.group_id;
  ELSE
    DELETE FROM osp_private.estimat_supply_doc_lineage WHERE document_id=NEW.id;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_supply_doc_lineage_write ON public.s3_documents;
CREATE TRIGGER estimat_supply_doc_lineage_write AFTER INSERT OR UPDATE OF id,owner_type,owner_id,doc_category,version_group_id,file_name
ON public.s3_documents FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_supply_doc_lineage_write();

CREATE OR REPLACE FUNCTION osp_private.estimat_supply_source_lineage_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF NEW.source='vor_file' AND NEW.s3_document_id IS NOT NULL AND EXISTS(
    SELECT 1 FROM osp_private.estimat_supply_doc_lineage d
    WHERE d.document_id=NEW.s3_document_id AND d.tender_id=NEW.tender_id) THEN
    INSERT INTO osp_private.estimat_supply_source_lineage(source_id,tender_id,document_id)
      VALUES(NEW.id,NEW.tender_id,NEW.s3_document_id)
      ON CONFLICT (source_id) DO UPDATE SET tender_id=excluded.tender_id,document_id=excluded.document_id;
    -- При повторной публикации H уже разобран, а A могла восстановиться
    -- после удаления всех файлов. Не оставляем два объёма между двумя
    -- запросами браузера/службы: zero A в той же транзакции с H.
    -- Любая ещё существующая обычная версия той же линии: пока парсер
    -- разбирал P3, могла опубликоваться P4. Не ждём разбора новой книги
    -- для устранения дубля. Цен/ссылок не касаемся.
    IF NEW.source_version LIKE 'file:'||NEW.s3_document_id::text||':%'
      AND NOT public.supply_rates_locked(NEW.tender_id) THEN
      BEGIN
        -- Не ждём встречный замок A (например, обычный перенос/удаление
        -- списка). NOWAIT откатывает H и предлагает повторить операцию.
        WITH chosen AS MATERIALIZED (
          SELECT a.id FROM public.tender_supply_sources a
          JOIN osp_private.estimat_supply_confirmed_file m ON a.tender_id=m.tender_id AND a.estimate_name=m.estimate_name
          WHERE m.document_id=NEW.s3_document_id AND m.tender_id=NEW.tender_id
            AND m.bound_source_id=NEW.id
            AND a.source='vor_tab'
            AND (a.positions_count>0 OR a.source_version IS DISTINCT FROM 'vor2-shadow:'||NEW.id::text||':'||NEW.s3_document_id::text)
          FOR UPDATE OF a NOWAIT
        )
        UPDATE public.tender_supply_sources a
        SET positions='[]'::jsonb,source_version='vor2-shadow:'||NEW.id::text||':'||NEW.s3_document_id::text
        WHERE a.id IN (SELECT id FROM chosen);
      EXCEPTION WHEN lock_not_available THEN
        RAISE EXCEPTION 'Список ВОР меняется — перечитайте данные' USING ERRCODE='40001';
      END;
    END IF;
  ELSIF TG_OP='UPDATE' AND NEW.source='vor_file' AND OLD.source='vor_file'
    AND NEW.tender_id=OLD.tender_id AND NEW.s3_document_id IS NULL
    AND (OLD.s3_document_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.s3_documents WHERE id=OLD.s3_document_id)) THEN
    -- FK ON DELETE SET NULL: документа уже нет. Явная отвязка
    -- существующего файла либо смена типа списка очищает связь.
    NULL;
  ELSE
    DELETE FROM osp_private.estimat_supply_source_lineage WHERE source_id=NEW.id;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_supply_source_lineage_write ON public.tender_supply_sources;
CREATE TRIGGER estimat_supply_source_lineage_write AFTER INSERT OR UPDATE OF source,s3_document_id,tender_id,id
ON public.tender_supply_sources FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_supply_source_lineage_write();

-- Повтор заполняет только фактическую принадлежность и не теряет
-- историю удалённых документов. prior_document_ids/имя не доказательство.
DELETE FROM osp_private.estimat_supply_doc_lineage l USING public.s3_documents d
WHERE d.id=l.document_id AND NOT (d.owner_type='tender' AND coalesce(d.doc_category IN ('vor','vor_statement'),false)
  AND d.file_name ~* '\.(xlsx|xlsm|xls)$' AND EXISTS(SELECT 1 FROM public.tenders t WHERE t.id=d.owner_id));
INSERT INTO osp_private.estimat_supply_doc_lineage(document_id,tender_id,group_id)
SELECT d.id,d.owner_id,coalesce(d.version_group_id,d.id) FROM public.s3_documents d JOIN public.tenders t ON t.id=d.owner_id
WHERE d.owner_type='tender' AND d.doc_category IN ('vor','vor_statement') AND d.file_name ~* '\.(xlsx|xlsm|xls)$'
ON CONFLICT(document_id) DO UPDATE SET tender_id=excluded.tender_id,group_id=excluded.group_id;
DELETE FROM osp_private.estimat_supply_source_lineage l USING public.tender_supply_sources r
WHERE r.id=l.source_id AND (r.source<>'vor_file' OR (r.s3_document_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM osp_private.estimat_supply_doc_lineage d WHERE d.document_id=r.s3_document_id AND d.tender_id=r.tender_id)));
INSERT INTO osp_private.estimat_supply_source_lineage(source_id,tender_id,document_id)
SELECT r.id,r.tender_id,r.s3_document_id FROM public.tender_supply_sources r
JOIN osp_private.estimat_supply_doc_lineage d ON d.document_id=r.s3_document_id AND d.tender_id=r.tender_id
WHERE r.source='vor_file'
ON CONFLICT(source_id) DO UPDATE SET tender_id=excluded.tender_id,document_id=excluded.document_id;

-- При неоднозначности старых списков не схлопываем цены, отказываем явно.
CREATE OR REPLACE VIEW osp_private.estimat_supply_line_binding WITH (security_invoker=true) AS
SELECT s.tender_id,s.version_group_id AS group_id,s.estimate_name,
  CASE WHEN b.n=1 THEN b.ids[1] END AS bound_source_id,b.n>1 AS binding_conflict
FROM osp_private.tender_vor_slots s
CROSS JOIN LATERAL (
  SELECT count(*) AS n,array_agg(l.source_id) AS ids
  FROM osp_private.estimat_supply_doc_lineage d
  JOIN osp_private.estimat_supply_source_lineage l ON l.document_id=d.document_id AND l.tender_id=d.tender_id
  JOIN public.tender_supply_sources r ON r.id=l.source_id AND r.tender_id=l.tender_id
    AND r.source='vor_file' AND (r.s3_document_id IS NULL OR r.s3_document_id=l.document_id)
  WHERE d.tender_id=s.tender_id AND d.group_id=s.version_group_id
) b
WHERE s.version_group_id=s.id AND s.estimate_name IS NOT NULL;

CREATE OR REPLACE VIEW osp_private.estimat_supply_file_mapping WITH (security_invoker=true) AS
SELECT b.tender_id,d.id AS document_id,b.estimate_name,b.bound_source_id,b.binding_conflict
FROM osp_private.estimat_supply_line_binding b JOIN public.s3_documents d
  ON d.owner_type='tender' AND d.owner_id=b.tender_id AND d.version_group_id=b.group_id
WHERE d.doc_category IN ('vor','vor_statement') AND d.file_name ~* '\.(xlsx|xlsm|xls)$';

-- Общее доказательство разобранной версии для обоих триггеров.
-- Совпадает с shadowedTabNames: все живые версии группы, не только
-- последняя. Удалённый исторический документ не входит в file_mapping.
CREATE OR REPLACE VIEW osp_private.estimat_supply_confirmed_file WITH (security_invoker=true) AS
SELECT m.tender_id,m.document_id,m.estimate_name,m.bound_source_id
FROM osp_private.estimat_supply_file_mapping m
JOIN public.tender_supply_sources h ON h.id=m.bound_source_id AND h.tender_id=m.tender_id
  AND h.source='vor_file' AND h.s3_document_id=m.document_id
  AND h.source_version LIKE 'file:'||m.document_id::text||':%'
WHERE NOT m.binding_conflict AND h.estimate_name<>m.estimate_name;

CREATE OR REPLACE FUNCTION osp_private.estimat_supply_mapping(p_tender uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
DECLARE v_scope uuid[];
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_roles ur WHERE ur.user_id=auth.uid()
    AND ur.is_approved AND NOT ur.is_blocked AND ur.counterparty_id IS NULL AND ur.role<>'contractor')
    OR NOT (coalesce(public.osp_can('tenders','view'),false) OR coalesce(public.osp_can('tenders_materials','view'),false)) THEN
    RAISE EXCEPTION USING ERRCODE='EM403',MESSAGE='actor_forbidden';
  END IF;
  v_scope:=public.osp_object_scope();
  IF NOT EXISTS(SELECT 1 FROM public.tenders t WHERE t.id=p_tender
    AND (v_scope IS NULL OR t.object_id=ANY(v_scope))) THEN
    RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='tender_not_found';
  END IF;
  IF EXISTS(SELECT 1 FROM osp_private.estimat_supply_file_mapping m WHERE m.tender_id=p_tender AND m.binding_conflict) THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='mapping_conflict';
  END IF;
  RETURN jsonb_build_object('mappings',coalesce((SELECT jsonb_agg(jsonb_build_object(
    'documentId',m.document_id,'estimateName',m.estimate_name,'boundSourceId',m.bound_source_id) ORDER BY m.document_id)
    FROM osp_private.estimat_supply_file_mapping m WHERE m.tender_id=p_tender),'[]'::jsonb));
END
$$;

-- Неблокирующий per-group lock: другая запись → 40001 и повтор.
-- Не ждём ряд слота/тендера после ряда списка или INSERT ON CONFLICT.
CREATE OR REPLACE FUNCTION osp_private.estimat_supply_source_mapping_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
DECLARE hint record; v_tender uuid; v_group uuid; v_rename boolean:=false; v_scope uuid[];
BEGIN
  IF NEW.source='vor_tab' THEN
    IF jsonb_typeof(NEW.positions)='array' AND jsonb_array_length(NEW.positions)>0 THEN
      -- Первая положительная A может одновременно вставляться с
      -- сохранением разобранной H. Без общего замка оба снимка не видят
      -- незакоммиченный ряд другого. Имя W закреплено за одним слотом;
      -- id слота — также id обычной группы (в том числе будущей).
      SELECT s.tender_id,s.id INTO v_tender,v_group
      FROM osp_private.tender_vor_slots s
      WHERE s.tender_id=NEW.tender_id AND s.estimate_name=NEW.estimate_name;
      IF v_group IS NOT NULL THEN
        IF NOT pg_try_advisory_xact_lock(hashtextextended('estimat-supply-line:'||v_tender::text||':'||v_group::text,0)) THEN
          RAISE EXCEPTION 'Список ВОР меняется — перечитайте данные' USING ERRCODE='40001';
        END IF;
        -- Повторный запрос после захвата замка видит последнюю запись H.
        IF EXISTS(SELECT 1 FROM osp_private.estimat_supply_confirmed_file m
          WHERE m.tender_id=NEW.tender_id AND m.estimate_name=NEW.estimate_name AND m.bound_source_id<>NEW.id) THEN
          RAISE EXCEPTION 'Файл ВОР уже разобран — перечитайте состав' USING ERRCODE='40001';
        END IF;
      END IF;
    END IF;
    -- Пустая A из атомарного shadow не захватывает новый замок.
    RETURN NEW;
  END IF;
  IF NEW.source IS DISTINCT FROM 'vor_file' THEN RETURN NEW; END IF;
  IF NEW.s3_document_id IS NOT NULL THEN
    SELECT owner_id,coalesce(version_group_id,id) INTO v_tender,v_group
    FROM public.s3_documents WHERE id=NEW.s3_document_id AND owner_type='tender'
      AND doc_category IN ('vor','vor_statement') AND file_name ~* '\.(xlsx|xlsm|xls)$';
  ELSIF TG_OP='UPDATE' AND OLD.s3_document_id IS NULL AND OLD.source='vor_file'
    AND OLD.tender_id=NEW.tender_id AND OLD.estimate_name IS DISTINCT FROM NEW.estimate_name THEN
    SELECT d.tender_id,d.group_id INTO v_tender,v_group
      FROM osp_private.estimat_supply_source_lineage l JOIN osp_private.estimat_supply_doc_lineage d
      ON d.document_id=l.document_id AND d.tender_id=l.tender_id WHERE l.source_id=OLD.id;
  END IF;
  IF v_group IS NULL THEN RETURN NEW; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('estimat-supply-line:'||v_tender::text||':'||v_group::text,0)) THEN
    RAISE EXCEPTION 'Список ВОР меняется — перечитайте данные' USING ERRCODE='40001';
  END IF;
  SELECT * INTO hint FROM osp_private.estimat_supply_line_binding b
    WHERE b.tender_id=v_tender AND b.group_id=v_group;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.tender_id IS DISTINCT FROM hint.tender_id OR hint.binding_conflict THEN
    RAISE EXCEPTION 'Неоднозначная линия ВОР' USING ERRCODE='23514';
  END IF;
  IF hint.bound_source_id IS NOT NULL AND hint.bound_source_id<>NEW.id THEN
    RAISE EXCEPTION 'У линии файла уже есть другой список расценки' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.tender_id IS DISTINCT FROM NEW.tender_id THEN
      RAISE EXCEPTION 'Не меняем тендер сохранённого списка' USING ERRCODE='23514';
    END IF;
    IF OLD.estimate_name IS DISTINCT FROM NEW.estimate_name THEN
      -- Метка связывает UPDATE с атомарным RPC переноса цен/ссылок;
      -- сама по себе права не даёт.
      v_scope:=public.osp_object_scope();
      v_rename:=hint.bound_source_id=OLD.id AND NEW.estimate_name=hint.estimate_name
        AND OLD.source='vor_file' AND OLD.s3_document_id IS NOT DISTINCT FROM NEW.s3_document_id
        AND current_setting('osp.estimat_supply_rename',true)=jsonb_build_array(NEW.tender_id,OLD.estimate_name,NEW.estimate_name,auth.uid())::text
        AND auth.uid() IS NOT NULL AND coalesce(public.supply_can_edit(),false)
        AND EXISTS(SELECT 1 FROM public.tenders t WHERE t.id=NEW.tender_id AND (v_scope IS NULL OR t.object_id=ANY(v_scope)));
      IF v_rename IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Не меняем имя уже сохранённого списка расценки' USING ERRCODE='23514';
      END IF;
    END IF;
    IF OLD.source='vor_file' AND hint.bound_source_id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Имя расценки занято другой линией ВОР' USING ERRCODE='23514';
    END IF;
  END IF;
  IF hint.bound_source_id IS NULL AND NEW.estimate_name IS DISTINCT FROM hint.estimate_name THEN
    RAISE EXCEPTION 'Имя списка ВОР изменилось — перечитайте файлы и сметы' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_supply_source_mapping_guard ON public.tender_supply_sources;
CREATE TRIGGER estimat_supply_source_mapping_guard BEFORE INSERT OR UPDATE ON public.tender_supply_sources
FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_supply_source_mapping_guard();

-- Тот же invoker RPC 20261022: прежние проверки, RLS и перенос
-- ссылок/цен/истории. Только exact H → закреплённое имя W для
-- доказанной линии; прямой UPDATE имени не подменяет перенос.
CREATE OR REPLACE FUNCTION public.supply_estimate_rename(p_tender uuid, p_from text, p_to text) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_rates integer;
  v_sources integer;
  v_links integer;
  v_rename_context text;
BEGIN
  IF NOT public.supply_can_edit() THEN
    RAISE EXCEPTION 'Нет права менять расценки снабжения' USING ERRCODE = '42501';
  END IF;
  IF coalesce(btrim(p_to), '') = '' OR p_from IS NULL THEN
    RAISE EXCEPTION 'Не задано имя ВОР' USING ERRCODE = '22023';
  END IF;
  IF p_from = p_to THEN
    RETURN jsonb_build_object('rates', 0, 'sources', 0, 'links', 0);
  END IF;
  IF EXISTS (SELECT 1 FROM public.tender_vor_supply_rates a
             JOIN public.tender_vor_supply_rates b
               ON b.tender_id = a.tender_id AND b.estimate_name = p_to AND b.material_key = a.material_key
             WHERE a.tender_id = p_tender AND a.estimate_name = p_from) THEN
    RAISE EXCEPTION 'В ВОР «%» уже есть цены на те же материалы — перенести автоматически нельзя', p_to
      USING ERRCODE = '23505', HINT = 'supply_rename_overlap';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tender_supply_links a
             JOIN public.tender_supply_links b
               ON b.tender_id = a.tender_id AND b.estimate_name = p_to AND b.material_key = a.material_key
             WHERE a.tender_id = p_tender AND a.estimate_name = p_from) THEN
    RAISE EXCEPTION 'В ВОР «%» уже есть ссылки на документы тех же материалов — перенести автоматически нельзя', p_to
      USING ERRCODE = '23505', HINT = 'supply_rename_overlap';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tender_supply_sources WHERE tender_id = p_tender AND estimate_name = p_to)
     AND EXISTS (SELECT 1 FROM public.tender_supply_sources WHERE tender_id = p_tender AND estimate_name = p_from) THEN
    RAISE EXCEPTION 'У ВОР «%» уже есть свой список позиций', p_to USING ERRCODE = '23505', HINT = 'supply_rename_overlap';
  END IF;
  UPDATE public.tender_vor_supply_rates SET estimate_name = p_to WHERE tender_id = p_tender AND estimate_name = p_from;
  GET DIAGNOSTICS v_rates = ROW_COUNT;
  v_rename_context:=current_setting('osp.estimat_supply_rename',true);
  PERFORM set_config('osp.estimat_supply_rename',jsonb_build_array(p_tender,p_from,p_to,auth.uid())::text,true);
  UPDATE public.tender_supply_sources SET estimate_name = p_to WHERE tender_id = p_tender AND estimate_name = p_from;
  GET DIAGNOSTICS v_sources = ROW_COUNT;
  PERFORM set_config('osp.estimat_supply_rename',coalesce(v_rename_context,''),true);
  UPDATE public.tender_supply_links SET estimate_name = p_to WHERE tender_id = p_tender AND estimate_name = p_from;
  GET DIAGNOSTICS v_links = ROW_COUNT;
  RETURN jsonb_build_object('rates', v_rates, 'sources', v_sources, 'links', v_links);
END
$$;

-- Сохраняем прежнюю защиту основания КП; новая группа требует фактического текущего события.
CREATE OR REPLACE FUNCTION osp_private.estimat_kp_basis_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Удаление физического родителя работает как у обычных КП. Нельзя удалять только сам
    -- факт: отсутствие ряда родителя в текущей транзакции, а не глубина стека, отличает каскад.
    IF NOT EXISTS (SELECT 1 FROM public.tenders WHERE id = OLD.tender_id)
       OR NOT EXISTS (SELECT 1 FROM public.counterparties WHERE id = OLD.counterparty_id)
       OR NOT EXISTS (SELECT 1 FROM osp_private.tender_vor_slots WHERE id = OLD.slot_id)
       OR NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_releases WHERE id = OLD.release_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Основание КП неизменяемо и удаляется только с родителем' USING ERRCODE = '23514';
  ELSIF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Основание КП неизменяемо' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_releases
           WHERE id = NEW.release_id AND slot_id = NEW.slot_id AND status = 'ready' AND published_at IS NOT NULL) THEN
    RAISE EXCEPTION 'КП привязывается только к опубликованному выпуску своего слота' USING ERRCODE = '23514';
  END IF;
  IF NEW.proposal_group_id IS NOT NULL AND (
      NEW.recorded_by IS DISTINCT FROM auth.uid()
      OR NOT EXISTS(SELECT 1 FROM public.tender_counterparty_proposals p
        WHERE p.tender_id=NEW.tender_id AND p.counterparty_id=NEW.counterparty_id AND p.proposal_group_id=NEW.proposal_group_id)
      OR NOT EXISTS(SELECT 1 FROM osp_private.estimat_slot_current_document c
        WHERE c.slot_id=NEW.slot_id AND c.tender_id=NEW.tender_id AND c.publication_id=NEW.publication_id
          AND c.release_id=NEW.release_id AND c.document_id=NEW.s3_document_id)
    ) THEN
    RAISE EXCEPTION 'Группа КП требует точного текущего опубликованного файла' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;

-- Узкое исключение для materialized слота: категории 'vor'/'vor_statement'
-- одной линии одного тендера. Ни владельца, ни произвольные категории не смешиваем.
CREATE OR REPLACE FUNCTION public.s3_documents_version_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF NEW.version_group_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.s3_documents o WHERE o.version_group_id=NEW.version_group_id AND o.id<>NEW.id
      AND (o.owner_type IS DISTINCT FROM NEW.owner_type OR o.owner_id IS DISTINCT FROM NEW.owner_id
        OR (o.doc_category IS DISTINCT FROM NEW.doc_category AND NOT (
          o.owner_type='tender' AND NEW.owner_type='tender'
          AND o.doc_category IN ('vor','vor_statement') AND NEW.doc_category IN ('vor','vor_statement')
          AND EXISTS(SELECT 1 FROM osp_private.tender_vor_slots s WHERE s.id=NEW.version_group_id
            AND s.version_group_id=s.id AND s.tender_id=NEW.owner_id))))
  ) THEN
    RAISE EXCEPTION 'Версии — только у файлов одного списка (тот же владелец и раздел)' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;

COMMENT ON FUNCTION public.s3_documents_version_guard() IS
  'Версии одного владельца/категории; только материализованный слот тендера может содержать прежний vor и новый vor_statement.';

-- Обычная новая книга тоже должна иметь определённый порядок относительно
-- publication/КП. Только INSERT (без уже захваченного ряда документа);
-- UPDATE/DELETE не берут этот замок после ряда, иначе возможен дедлок FK.
CREATE OR REPLACE FUNCTION osp_private.estimat_vor_doc_insert_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF NEW.owner_type='tender' AND NEW.doc_category IN ('vor','vor_statement') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:'||NEW.owner_id::text,0));
  END IF;
  -- Зарезервированный ключ не может стать подтверждённым документом
  -- после того, как уборщик получил право удалить запоздалую копию.
  -- FOR SHARE также сериализует совпавший key/id другого списка.
  PERFORM 1 FROM osp_private.estimat_publication_objects
    WHERE document_id=NEW.id OR s3_key=NEW.s3_key FOR SHARE;
  IF EXISTS(SELECT 1 FROM osp_private.estimat_publication_objects
    WHERE (document_id=NEW.id OR s3_key=NEW.s3_key) AND lease_until<=clock_timestamp()) THEN
    RAISE EXCEPTION 'Истекла аренда копии выпуска' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_vor_doc_insert_scope ON public.s3_documents;
CREATE TRIGGER estimat_vor_doc_insert_scope BEFORE INSERT ON public.s3_documents
FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_vor_doc_insert_scope();

-- Общее сериализующее звено для публикации и прежних W/КП. Проверка
-- текущего охвата производится уже под замком фактического ряда тендера.
CREATE OR REPLACE FUNCTION osp_private.estimat_lock_estimate_scope(p_tender uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
DECLARE v_scope uuid[]; v_object uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:'||p_tender::text,0));
  SELECT t.object_id INTO v_object FROM public.tenders t WHERE t.id=p_tender FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Тендер не найден' USING ERRCODE='P0002'; END IF;
  v_scope:=public.osp_object_scope();
  IF auth.uid() IS NULL OR NOT coalesce(public.osp_can('tenders','edit'),false)
    OR (v_scope IS NOT NULL AND NOT coalesce(v_object=ANY(v_scope),false)) THEN
    RAISE EXCEPTION 'Нет права изменения тендера' USING ERRCODE='42501';
  END IF;
END
$$;

-- Реальная авторизация и блокировки в каждом коротком этапе publish/load.
-- Общий замок тендера всегда до замка binding, ряда тендера, связи и слота.
CREATE OR REPLACE FUNCTION osp_private.estimat_publication_lock(p_release uuid,p_version text,p_kind text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
DECLARE r record; v_scope uuid[]; actor record; c record;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('publish','load') OR p_version IS NULL OR p_version !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='invalid_request';
  END IF;
  PERFORM osp_private.estimat_require('edit');
  IF p_kind='load' AND NOT coalesce(public.osp_can('tenders','edit'),false) THEN
    RAISE EXCEPTION USING ERRCODE='EM403',MESSAGE='actor_forbidden';
  END IF;
  v_scope:=public.osp_object_scope();
  SELECT l.id AS link_id,l.tender_id INTO r FROM osp_private.estimat_vor_releases x
    JOIN osp_private.estimat_vor_links l ON l.id=x.link_id JOIN public.tenders t ON t.id=l.tender_id
    WHERE x.id=p_release AND x.status='ready' AND t.tender_type='main'
      AND (v_scope IS NULL OR (l.object_id=ANY(v_scope) AND t.object_id=ANY(v_scope)));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='release_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:'||r.tender_id::text,0));
  SELECT ur.user_id AS id,ur.role,nullif(btrim(ur.full_name),'') AS name INTO actor FROM public.user_roles ur
    WHERE ur.user_id=auth.uid() AND ur.is_approved AND NOT ur.is_blocked
      AND ur.counterparty_id IS NULL AND ur.role<>'contractor' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EM403',MESSAGE='actor_forbidden'; END IF;
  PERFORM osp_private.estimat_link_require(r.link_id,'edit');
  IF p_kind='load' AND NOT coalesce(public.osp_can('tenders','edit'),false) THEN
    RAISE EXCEPTION USING ERRCODE='EM403',MESSAGE='actor_forbidden';
  END IF;
  SELECT x.*,l.tender_id,l.object_id,l.last_release_id,s.row_version,s.version_group_id,s.name AS slot_name,s.estimate_name
    INTO r FROM osp_private.estimat_vor_releases x JOIN osp_private.estimat_vor_links l ON l.id=x.link_id
    JOIN osp_private.tender_vor_slots s ON s.id=l.slot_id
    WHERE x.id=p_release AND x.status='ready' AND l.state='active' AND s.archived_at IS NULL FOR UPDATE OF s;
  IF NOT FOUND OR r.last_release_id IS DISTINCT FROM p_release OR NOT r.publication_checked THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='release_not_current';
  END IF;
  IF p_version<>r.row_version::text THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='target_version_conflict',DETAIL=jsonb_build_object('currentTargetVersion',r.row_version::text)::text;
  END IF;
  IF p_kind='publish' AND r.publication_error IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='publication_incompatible',DETAIL=jsonb_build_object('publicationError',r.publication_error)::text;
  END IF;
  SELECT * INTO c FROM osp_private.estimat_slot_current_document WHERE slot_id=r.slot_id;
  RETURN jsonb_build_object('releaseId',r.id,'linkId',r.link_id,'slotId',r.slot_id,'tenderId',r.tender_id,
    'targetVersion',r.row_version::text,'versionGroupId',r.version_group_id,'estimateName',r.estimate_name,'slotName',r.slot_name,
    'seq',r.seq,'s3Key',r.s3_key,'fileSha256',r.file_sha256,'fileSize',r.file_size,
    'actorId',actor.id,'actorName',actor.name,'actorRole',actor.role,
    'currentDocumentId',c.document_id,'currentPublication',CASE WHEN c.publication_id IS NULL THEN NULL ELSE
      jsonb_build_object('publicationId',c.publication_id,'releaseId',c.release_id,'s3DocumentId',c.document_id,'publishedAt',c.published_at) END);
END
$$;

-- Проекция только неизменяемого, проверенного базиса готового выпуска.
-- Порядок разделов — последовательные блоки, как в human ВОР генератора.
-- Количество материала уже является общим расходом, не умножаем на qtyRatio.
CREATE OR REPLACE FUNCTION osp_private.estimat_release_estimate_rows(p_release uuid,p_tender uuid,p_name text) RETURNS jsonb
LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp
AS $$
DECLARE v_rows jsonb; out_rows jsonb;
BEGIN
  SELECT b.rows INTO v_rows FROM osp_private.estimat_vor_releases r
    JOIN osp_private.estimat_vor_bases b ON b.id=r.basis_id AND b.link_id=r.link_id AND b.kind='release'
    JOIN osp_private.estimat_vor_links l ON l.id=r.link_id AND l.last_release_id=r.id
    JOIN osp_private.tender_vor_slots s ON s.id=l.slot_id AND s.tender_id=l.tender_id
    JOIN public.tenders t ON t.id=l.tender_id AND t.object_id=l.object_id
    JOIN osp_private.estimat_bindings bind ON bind.object_id=t.object_id AND bind.project_id=l.project_id AND bind.live_enabled
    WHERE r.id=p_release AND r.status='ready' AND r.publication_checked AND t.id=p_tender
      AND t.tender_type='main' AND t.deleted_at IS NULL
      AND t.status IN ('Заявка на тендер','Подготовка ВОР','Идет тендерная процедура','Подведение итогов')
      AND l.state='active' AND s.archived_at IS NULL AND s.estimate_name=p_name;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='release_not_current'; END IF;
  -- Проверяем до вставки: numeric(15,4) и varchar не должны округлять/усекать
  -- исходные данные. Включая каждый материал, без пересчёта агрегатов.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rows) x
    CROSS JOIN LATERAL (
      SELECT x AS q UNION ALL SELECT m FROM jsonb_array_elements(x->'materials') m
    ) z
    WHERE jsonb_typeof(z.q->'quantity') IS DISTINCT FROM 'number'
      OR abs((z.q->>'quantity')::numeric)>=100000000000
      OR round((z.q->>'quantity')::numeric,4)<>(z.q->>'quantity')::numeric
      OR char_length(z.q->>'unit')>50
      OR char_length(x->'printed'->>'costTypeName')>255
  ) THEN RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='estimate_unsupported'; END IF;
  WITH works AS (
    SELECT x AS w,ord,
      lower(x->>'costCategoryId') AS cat_id,x->'printed'->>'costCategoryName' AS cat_name,
      lower(x->>'costTypeId') AS type_id,x->'printed'->>'costTypeName' AS type_name
    FROM jsonb_array_elements(v_rows) WITH ORDINALITY e(x,ord)
  ), marked AS (
    SELECT *,
      (ord=1 OR (cat_id,cat_name) IS DISTINCT FROM (lag(cat_id) OVER w,lag(cat_name) OVER w)) AS new_cat,
      (ord=1 OR (type_id,type_name) IS DISTINCT FROM (lag(type_id) OVER w,lag(type_name) OVER w)) AS new_type
    FROM works WINDOW w AS (ORDER BY ord)
  ), groups AS (
    SELECT *,sum(new_cat::integer) OVER(ORDER BY ord) AS cat_no FROM marked
  ), numbered AS (
    SELECT *,sum((new_cat OR new_type)::integer) OVER(PARTITION BY cat_no ORDER BY ord) AS type_no FROM groups
  ), entries AS (
    SELECT ord,0 AS kind,0::bigint AS sub,NULL::text AS code,NULL::text AS cost_type,
      'Категория: '||cat_name AS cost_name,NULL::text AS calculation_note,NULL::text AS unit,
      NULL::numeric AS work_volume,NULL::numeric AS material_consumption,true AS is_section,
      cat_no::text AS original_row_number,0 AS outline_level,NULL::text AS source_item_id,NULL::text AS source_material_id
    FROM numbered WHERE new_cat
    UNION ALL
    SELECT ord,1,0,NULL,NULL,'Вид: '||type_name,NULL,NULL,NULL,NULL,true,
      cat_no::text||'.'||type_no::text,1,NULL,NULL FROM numbered WHERE new_cat OR new_type
    UNION ALL
    SELECT ord,2,0,'Р',type_name,w->>'description',w->'printed'->>'notes',w->>'unit',
      (w->>'quantity')::numeric,NULL,false,ord::text,2,(w->>'itemId')::uuid::text,NULL FROM numbered
    UNION ALL
    SELECT ord,3,mord,'мат.',type_name,m->>'description',NULL,m->>'unit',
      NULL,(m->>'quantity')::numeric,false,NULL,3,(w->>'itemId')::uuid::text,(m->>'id')::uuid::text
    FROM numbered CROSS JOIN LATERAL jsonb_array_elements(w->'materials') WITH ORDINALITY mm(m,mord)
  ), positioned AS (
    SELECT row_number() OVER(ORDER BY ord,kind,sub)::integer AS row_number,
      code,cost_type,cost_name,calculation_note,unit,work_volume,material_consumption,
      is_section,original_row_number,outline_level,source_item_id,source_material_id FROM entries
  )
  SELECT coalesce(jsonb_agg(to_jsonb(positioned) ORDER BY row_number),'[]'::jsonb) INTO out_rows FROM positioned;
  IF jsonb_array_length(out_rows)>50000 THEN RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='estimate_unsupported'; END IF;
  RETURN out_rows;
END
$$;

-- Общая реализация Э2: прежний КП остаётся на прежней версии.
CREATE OR REPLACE FUNCTION osp_private.tender_estimate_replace_impl(p_tender uuid, p_estimate_name text, p_rows jsonb,
                                                         p_expected_version uuid, p_source text,
                                                         p_release uuid, p_document uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cur public.tender_estimate_versions%ROWTYPE;
  v_kept boolean := false;
  v_kp integer := 0;
  v_seq integer;
  v_new uuid;
  v_rows integer := 0;
  v_now timestamptz := now();
  v_name text;
  v_role text;
  v_desc text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Нужен вход' USING ERRCODE = '42501';
  END IF;
  IF NOT public.osp_can('tenders', 'edit') THEN
    RAISE EXCEPTION 'tender_estimate_forbidden: менять ВОР может только сотрудник с правкой раздела «Тендеры»' USING ERRCODE = '42501';
  END IF;
  IF p_estimate_name IS NULL OR btrim(p_estimate_name) = '' OR length(p_estimate_name) > 500 THEN
    RAISE EXCEPTION 'tender_estimate_name: нужно название ВОР (до 500 знаков)' USING ERRCODE = '22023';
  END IF;
  IF NOT (p_source='manual_import' AND p_release IS NULL OR p_source='estimat_release' AND p_release IS NOT NULL AND p_document IS NULL) OR p_source IS NULL THEN
    RAISE EXCEPTION 'tender_estimate_source: неверный источник' USING ERRCODE = '22023';
  END IF;
  PERFORM osp_private.estimat_lock_estimate_scope(p_tender);
  IF p_source='estimat_release' THEN
    -- Не принимаем состав со стороны вызова даже в закрытую реализацию.
    p_rows:=osp_private.estimat_release_estimate_rows(p_release,p_tender,p_estimate_name);
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 50000 THEN
    RAISE EXCEPTION 'tender_estimate_rows: нужен список строк ВОР (не больше 50 000)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'object') THEN
    RAISE EXCEPTION 'tender_estimate_rows: каждая строка ВОР — объект с полями' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_rows) AS r(row_number integer) WHERE r.row_number IS NULL) THEN
    RAISE EXCEPTION 'tender_estimate_rows: у каждой строки ВОР нужен номер (row_number)' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT r.row_number) <> count(*) FROM jsonb_to_recordset(p_rows) AS r(row_number integer)) THEN
    RAISE EXCEPTION 'tender_estimate_rows: номера строк ВОР повторяются' USING ERRCODE = '22023';
  END IF;
  IF p_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.s3_documents d
                                             WHERE d.id = p_document AND d.owner_type = 'tender' AND d.owner_id = p_tender) THEN
    RAISE EXCEPTION 'tender_estimate_document: файл ВОР — не этого тендера' USING ERRCODE = '22023';
  END IF;

  -- Две замены одного ВОР — по очереди: вторая увидит версию первой и получит отказ.
  -- Сначала общий замок (тот же, что у tender_proposal_replace), затем замок имени.
  PERFORM pg_advisory_xact_lock(hashtextextended('tender_estimate:' || p_tender::text || ':' || p_estimate_name, 0));
  SELECT * INTO v_cur FROM public.tender_estimate_versions v
   WHERE v.tender_id = p_tender AND v.estimate_name = p_estimate_name AND v.superseded_at IS NULL
   FOR UPDATE;
  IF v_cur.id IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'tender_estimate_stale: ВОР «%» уже изменили — обновите страницу и загрузите файл снова', p_estimate_name
      USING ERRCODE = '40001', HINT = 'expected_version';
  END IF;
  -- Удалить ВОР, которого нет, — менять нечего.
  IF p_source='manual_import' AND v_cur.id IS NULL AND jsonb_array_length(p_rows) = 0 THEN
    RETURN jsonb_build_object('version_id', NULL, 'seq', NULL, 'rows', 0, 'previous_version_id', NULL, 'previous_seq', NULL,
                              'previous_kept', false, 'kp_counterparties', 0);
  END IF;

  PERFORM set_config('osp.estimate_replace', 'on', true);
  IF v_cur.id IS NOT NULL THEN
    -- Строки версии — под замок: КП, которое загружают прямо сейчас (его внешний ключ ждёт строку), будет учтено.
    PERFORM 1 FROM public.tender_estimate_items i WHERE i.version_id = v_cur.id FOR UPDATE;
    SELECT count(DISTINCT p.counterparty_id)::integer INTO v_kp
      FROM public.tender_counterparty_proposals p
      JOIN public.tender_estimate_items i ON i.id = p.estimate_item_id
     WHERE i.version_id = v_cur.id;
    v_kept := v_kp > 0;
    IF v_kept THEN
      UPDATE public.tender_estimate_items SET superseded_at = v_now WHERE version_id = v_cur.id;
      UPDATE public.tender_estimate_versions SET superseded_at = v_now WHERE id = v_cur.id;
    ELSE
      DELETE FROM public.tender_estimate_items WHERE version_id = v_cur.id;
      DELETE FROM public.tender_estimate_versions WHERE id = v_cur.id;
    END IF;
  END IF;

  IF p_source='estimat_release' OR jsonb_array_length(p_rows) > 0 THEN
    v_seq := CASE WHEN v_cur.id IS NOT NULL AND NOT v_kept THEN v_cur.seq
                  ELSE coalesce((SELECT max(v.seq) FROM public.tender_estimate_versions v
                                  WHERE v.tender_id = p_tender AND v.estimate_name = p_estimate_name), 0) + 1 END;
    v_rows := jsonb_array_length(p_rows);
    INSERT INTO public.tender_estimate_versions (tender_id, estimate_name, seq, source, release_id, s3_document_id, rows_count,
                                                 created_by, created_at)
    VALUES (p_tender, p_estimate_name, v_seq, p_source, p_release, p_document, v_rows, v_uid, v_now)
    RETURNING id INTO v_new;
    INSERT INTO public.tender_estimate_items (tender_id, estimate_name, version_id, row_number, code, cost_type, cost_name,
                                              calculation_note, unit, work_volume, material_consumption, is_section,
                                              original_row_number, outline_level, source_item_id, source_material_id)
    SELECT p_tender, p_estimate_name, v_new, r.row_number, r.code, r.cost_type, coalesce(r.cost_name, ''), r.calculation_note,
           r.unit, r.work_volume, r.material_consumption, coalesce(r.is_section, false), r.original_row_number,
           coalesce(r.outline_level, 0),
           CASE WHEN p_source='estimat_release' THEN r.source_item_id END,
           CASE WHEN p_source='estimat_release' THEN r.source_material_id END
      FROM jsonb_to_recordset(p_rows) AS r(row_number integer, code text, cost_type text, cost_name text, calculation_note text,
                                           unit text, work_volume numeric, material_consumption numeric, is_section boolean,
                                           original_row_number text, outline_level integer, source_item_id uuid, source_material_id uuid);
  END IF;

  v_desc := format('ВОР «%s»: ', p_estimate_name) || CASE
    WHEN v_new IS NULL AND v_kept THEN format('удалён; версия %s сохранена — на неё есть КП (%s орг.)', v_cur.seq, v_kp)
    WHEN v_new IS NULL THEN format('удалён (%s поз.)', v_cur.rows_count)
    WHEN v_cur.id IS NULL THEN format('загружен, %s поз.', v_rows)
    WHEN v_kept THEN format('загружена версия %s (%s поз.); версия %s сохранена — на неё есть КП (%s орг.)', v_seq, v_rows, v_cur.seq, v_kp)
    ELSE format('состав заменён: %s поз. (было %s)', v_rows, v_cur.rows_count) END;
  SELECT nullif(btrim(ur.full_name), ''), ur.role INTO v_name, v_role FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1;
  IF p_source='estimat_release' THEN
    INSERT INTO public.tender_audit_log (tender_id,event_type,old_value,new_value,description,changed_by_name,changed_by_role)
      VALUES(p_tender,'estimat_vor_loaded',NULL,NULL,'Выпуск живой ВОР EstiMat загружен во вкладку ВОР',coalesce(v_name,'Пользователь'),v_role);
  ELSE
  INSERT INTO public.tender_audit_log (tender_id, event_type, old_value, new_value, description, changed_by_name, changed_by_role)
  VALUES (p_tender, 'vor_replaced',
          CASE WHEN v_cur.id IS NULL THEN NULL
               ELSE jsonb_build_object('estimate_name', p_estimate_name, 'version_id', v_cur.id, 'seq', v_cur.seq,
                                       'rows', v_cur.rows_count, 'kept', v_kept, 'kp_counterparties', v_kp) END,
          CASE WHEN v_new IS NULL THEN NULL
               ELSE jsonb_build_object('estimate_name', p_estimate_name, 'version_id', v_new, 'seq', v_seq, 'rows', v_rows,
                                       'source', p_source) END,
          v_desc, coalesce(v_name, 'Пользователь'), v_role);
  END IF;

  PERFORM set_config('osp.estimate_replace', 'off', true);
  RETURN jsonb_build_object('version_id', v_new, 'seq', CASE WHEN v_new IS NULL THEN NULL ELSE v_seq END, 'rows', v_rows,
                            'previous_version_id', v_cur.id, 'previous_seq', v_cur.seq, 'previous_kept', v_kept,
                            'kp_counterparties', v_kp);
END
$$;

-- Публичный контракт ручной загрузки остаётся прежним, но не принимает
-- ни признак живого источника, ни чужие идентификаторы строк выпуска.
CREATE OR REPLACE FUNCTION public.tender_estimate_replace(p_tender uuid,p_estimate_name text,p_rows jsonb,
  p_expected_version uuid DEFAULT NULL,p_source text DEFAULT 'manual_import',
  p_release uuid DEFAULT NULL,p_document uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.osp_can('tenders','edit'),false) THEN
    RAISE EXCEPTION 'Нет права изменения тендера' USING ERRCODE='42501';
  END IF;
  IF p_source IS DISTINCT FROM 'manual_import' OR p_release IS NOT NULL
    OR (jsonb_typeof(p_rows)='array' AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) e
      WHERE e->>'source_item_id' IS NOT NULL OR e->>'source_material_id' IS NOT NULL)) THEN
    RAISE EXCEPTION 'tender_estimate_source: ручная загрузка не принимает выпуск EstiMat' USING ERRCODE='22023';
  END IF;
  RETURN osp_private.tender_estimate_replace_impl(p_tender,p_estimate_name,p_rows,p_expected_version,'manual_import',NULL,p_document);
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_load_release(p_release uuid,p_target_version text,p_name text,p_expected_version uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET application_name='osp:internal'
AS $$
DECLARE c jsonb; v_slot uuid; v_tender uuid; v_name text; cur public.tender_estimate_versions%ROWTYPE; result jsonb; v_version text; v_actual jsonb;
BEGIN
  c:=osp_private.estimat_publication_lock(p_release,p_target_version,'load');
  v_slot:=(c->>'slotId')::uuid;v_tender:=(c->>'tenderId')::uuid;
  IF p_name IS NOT NULL AND (btrim(p_name)='' OR p_name<>btrim(p_name) OR char_length(p_name)>500) THEN
    RAISE EXCEPTION USING ERRCODE='EM422',MESSAGE='invalid_request';
  END IF;
  IF c->>'estimateName' IS NOT NULL THEN
    v_name:=c->>'estimateName';
    IF p_name IS NOT NULL AND p_name<>v_name THEN RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='estimate_name_conflict'; END IF;
  ELSE
    v_name:=coalesce(p_name,c->>'slotName');
  END IF;
  IF EXISTS(SELECT 1 FROM osp_private.tender_vor_slots WHERE tender_id=v_tender AND estimate_name=v_name AND id<>v_slot) THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='estimate_name_conflict';
  END IF;
  SELECT * INTO cur FROM public.tender_estimate_versions
    WHERE tender_id=v_tender AND estimate_name=v_name AND superseded_at IS NULL FOR UPDATE;
  IF cur.id IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='estimate_version_conflict';
  END IF;
  IF c->>'estimateName' IS NULL AND cur.id IS NOT NULL AND p_name IS NULL THEN
    -- Выбор существующей независимой ручной сметы должен быть явным.
    RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='estimate_name_conflict';
  END IF;
  IF c->>'estimateName' IS NOT NULL AND cur.source='estimat_release' AND cur.release_id=p_release THEN
    -- В текущую строку могли внести ручную правку. No-op только для
    -- действительно точного состава этой книги, иначе явная перезагрузка.
    PERFORM 1 FROM public.tender_estimate_items WHERE version_id=cur.id FOR UPDATE;
    SELECT coalesce(jsonb_agg(jsonb_build_object('row_number',i.row_number,'code',i.code,
      'cost_type',i.cost_type,'cost_name',i.cost_name,'calculation_note',i.calculation_note,'unit',i.unit,
      'work_volume',i.work_volume,'material_consumption',i.material_consumption,'is_section',i.is_section,
      'original_row_number',i.original_row_number,'outline_level',i.outline_level,
      'source_item_id',i.source_item_id,'source_material_id',i.source_material_id) ORDER BY i.row_number),'[]'::jsonb)
    INTO v_actual FROM public.tender_estimate_items i WHERE i.version_id=cur.id;
    IF v_actual=osp_private.estimat_release_estimate_rows(p_release,v_tender,v_name) THEN
      result:=jsonb_build_object('version_id',cur.id,'seq',cur.seq,'rows',cur.rows_count,'previous_version_id',NULL,
        'previous_seq',NULL,'previous_kept',false,'kp_counterparties',0);
      RETURN jsonb_build_object('releaseId',p_release,'targetVorId',v_slot,'targetVersion',p_target_version,
        'estimateName',v_name,'version',result,'already',true);
    END IF;
  END IF;
  UPDATE osp_private.tender_vor_slots SET estimate_name=v_name WHERE id=v_slot;
  result:=osp_private.tender_estimate_replace_impl(v_tender,v_name,NULL,p_expected_version,'estimat_release',p_release,NULL);
  UPDATE osp_private.tender_vor_slots SET row_version=row_version+1 WHERE id=v_slot RETURNING row_version::text INTO v_version;
  RETURN jsonb_build_object('releaseId',p_release,'targetVorId',v_slot,'targetVersion',v_version,
    'estimateName',v_name,'version',result,'already',false);
END
$$;

-- Атомарная прежняя загрузка КП плюс закрытый факт публикации, без изменения её ответа.
CREATE OR REPLACE FUNCTION public.tender_proposal_replace(p_tender uuid, p_counterparty uuid,
  p_estimate_name text, p_expected_versions uuid[], p_rows jsonb, p_proposal_date date DEFAULT NULL,
  p_clear boolean DEFAULT false) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_staff boolean := coalesce(public.osp_can('tenders', 'edit'), false);
  v_versions uuid[];
  v_expected uuid[];
  v_group uuid := gen_random_uuid();
  v_prepared jsonb;
  v_rows integer;
  v_participant_status text;
BEGIN
  IF auth.uid() IS NULL OR p_tender IS NULL OR p_counterparty IS NULL THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;
  IF p_clear IS NULL OR (p_clear AND NOT v_staff) THEN
    RAISE EXCEPTION 'Нет права удаления КП' USING ERRCODE = '42501';
  END IF;
  IF v_staff THEN
    IF (NOT p_clear AND (p_estimate_name IS NULL OR p_proposal_date IS NULL))
       OR (p_clear AND p_proposal_date IS NOT NULL) THEN
      RAISE EXCEPTION 'Выберите ВОР и дату КП' USING ERRCODE = '22023';
    END IF;
  ELSE
    -- Яндекс: шлюз кабинета читал КП, но не разрешал их менять.
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;
  IF p_expected_versions IS NULL OR cardinality(p_expected_versions) = 0
     OR p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Нужны версии и строки КП' USING ERRCODE = '22023';
  END IF;
  v_rows := jsonb_array_length(p_rows);
  IF (p_clear AND v_rows <> 0) OR (NOT p_clear AND (v_rows = 0 OR v_rows > 50000)) THEN
    RAISE EXCEPTION 'Нужен непустой список строк КП (не больше 50 000) или явное удаление КП' USING ERRCODE = '22023';
  END IF;

  BEGIN
    PERFORM osp_private.estimat_lock_estimate_scope(p_tender);
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE='42501';
  END;
  -- Под тем же замком проверяем тендер/участника и блокируем изменение их статуса.
  PERFORM 1 FROM public.tenders t WHERE t.id = p_tender AND t.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501'; END IF;
  SELECT tc.status::text INTO v_participant_status FROM public.tender_counterparties tc
    WHERE tc.tender_id = p_tender AND tc.counterparty_id = p_counterparty FOR UPDATE;
  IF NOT p_clear AND (v_participant_status IS NULL OR v_participant_status = 'declined') THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;
  IF NOT v_staff AND NOT coalesce(public.bid_tender_open(p_tender), false) THEN
    RAISE EXCEPTION 'Нет права загрузки КП' USING ERRCODE = '42501';
  END IF;

  SELECT array_agg(v.id ORDER BY v.id) INTO v_versions FROM public.tender_estimate_versions v
   WHERE v.tender_id = p_tender AND v.superseded_at IS NULL
     AND (p_estimate_name IS NULL OR v.estimate_name = p_estimate_name)
     -- Пустой выпуск — версия-маркер вкладки, но не состав КП. Старый
     -- клиент строит ожидаемый набор именно из видимых текущих строк.
     AND EXISTS (SELECT 1 FROM public.tender_estimate_items i WHERE i.version_id=v.id AND i.superseded_at IS NULL);
  SELECT array_agg(e ORDER BY e) INTO v_expected FROM unnest(p_expected_versions) e;
  IF v_versions IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'ВОР уже изменили. Обновите страницу и распознайте КП заново.'
      USING ERRCODE = '40001', HINT = 'expected_version';
  END IF;
  -- FOR SHARE совместим с существующим KEY SHARE триггера КП; не допускает
  -- обычную правку объёмов строки во время расчёта. Э1 ждёт общего замка.
  PERFORM 1 FROM public.tender_estimate_items i WHERE i.tender_id = p_tender
    AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL ORDER BY i.id FOR SHARE;
  IF p_clear THEN
    DELETE FROM public.tender_counterparty_proposals p USING public.tender_estimate_items i
      WHERE p.tender_id = p_tender AND p.counterparty_id = p_counterparty AND p.estimate_item_id = i.id
        AND i.tender_id = p_tender AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL;
    -- Статус соответствует всем КП, включая сохранённую историю.
    IF NOT EXISTS (SELECT 1 FROM public.tender_counterparty_proposals p
      WHERE p.tender_id = p_tender AND p.counterparty_id = p_counterparty) THEN
      UPDATE public.tender_counterparties SET status = 'request_sent'
        WHERE tender_id = p_tender AND counterparty_id = p_counterparty;
    END IF;
    RETURN v_group;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'object') THEN
    RAISE EXCEPTION 'Некорректная строка КП' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) e
     WHERE jsonb_typeof(e->'i') IS DISTINCT FROM 'string'
        OR jsonb_typeof(e->'m') IS DISTINCT FROM 'number'
        OR jsonb_typeof(e->'w') IS DISTINCT FROM 'number'
        OR (e ? 'n' AND jsonb_typeof(e->'n') NOT IN ('null', 'string'))
        OR (e - ARRAY['i','m','w','n']) <> '{}'::jsonb
  ) THEN RAISE EXCEPTION 'Некорректные поля строки КП' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(DISTINCT r.i) <> v_rows FROM jsonb_to_recordset(p_rows) r(i uuid)) THEN
    RAISE EXCEPTION 'Позиции КП повторяются' USING ERRCODE = '22023';
  END IF;
  -- До удаления проверяем все id, цены и переполнения числовых полей.
  WITH prices AS (
    SELECT r.i, r.m::numeric(15,2) AS m, r.w::numeric(15,2) AS w, r.n
    FROM jsonb_to_recordset(p_rows) r(i uuid, m numeric, w numeric, n text)
  ), totals AS (
    SELECT r.*, (r.m + r.w)::numeric(15,2) AS u,
      round(r.m * coalesce(i.material_consumption, 0), 2)::numeric(15,2) AS tm,
      round(r.w * coalesce(i.work_volume, 0), 2)::numeric(15,2) AS tw
      FROM prices r JOIN public.tender_estimate_items i ON i.id = r.i
      WHERE i.tender_id = p_tender AND i.version_id = ANY(v_versions)
        AND i.superseded_at IS NULL AND NOT coalesce(i.is_section, false)
  )
  SELECT jsonb_agg(jsonb_build_object('i', i, 'm', m, 'w', w, 'n', n, 'u', u,
    'tm', tm, 'tw', tw, 't', (tm + tw)::numeric(15,2))) INTO v_prepared FROM totals;
  IF NOT v_staff AND v_rows <> (
    SELECT count(*) FROM public.tender_estimate_items i WHERE i.tender_id = p_tender
      AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL AND NOT coalesce(i.is_section, false)
  ) THEN RAISE EXCEPTION 'В шаблоне не все позиции текущих ВОР' USING ERRCODE = '22023'; END IF;
  IF coalesce(jsonb_array_length(v_prepared), 0) <> v_rows THEN
    RAISE EXCEPTION 'КП содержит позиции не из выбранной текущей версии ВОР' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.tender_counterparty_proposals p USING public.tender_estimate_items i
   WHERE p.tender_id = p_tender AND p.counterparty_id = p_counterparty AND p.estimate_item_id = i.id
     AND i.tender_id = p_tender AND i.version_id = ANY(v_versions) AND i.superseded_at IS NULL;
  INSERT INTO public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id,
    unit_price_materials, unit_price_works, total_unit_price, total_materials, total_works, total_cost,
    participant_note, proposal_date, proposal_group_id)
  SELECT p_tender, p_counterparty, r.i, r.m, r.w, r.u, r.tm, r.tw, r.t, r.n, p_proposal_date, v_group
   FROM jsonb_to_recordset(v_prepared) r(i uuid, m numeric, w numeric, u numeric, tm numeric, tw numeric, t numeric, n text);
  -- Статус больше не запаздывает относительно конкурентного удаления.
  -- Для подрядчика сохраняем ограничение contractor_set_participation.
  IF v_staff OR v_participant_status <> 'accepted_for_work' THEN
    UPDATE public.tender_counterparties SET status = 'proposal_provided'
      WHERE tender_id = p_tender AND counterparty_id = p_counterparty;
  END IF;
  -- Точное событие текущего опубликованного файла каждой линии на
  -- момент этой загрузки КП, под тем же замком, что и publish.
  INSERT INTO osp_private.estimat_kp_basis(tender_id,counterparty_id,slot_id,release_id,source,
    recorded_by,proposal_group_id,publication_id,s3_document_id)
  SELECT p_tender,p_counterparty,c.slot_id,c.release_id,'staff_upload',
    auth.uid(),v_group,c.publication_id,c.document_id
  FROM osp_private.estimat_slot_current_document c
  WHERE c.tender_id=p_tender AND c.publication_id IS NOT NULL;
  RETURN v_group;
END
$$;

-- Метаданные текущего публичного файла показываем только при охвате
-- захваченного объекта связи, а не по одному текущему объекту тендера.
CREATE OR REPLACE FUNCTION osp_private.estimat_current_publication_meta(p_slot uuid,p_scope uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp
AS $$
  SELECT jsonb_build_object('publicationId',c.publication_id,'releaseId',c.release_id,
    's3DocumentId',c.document_id,'publishedAt',c.published_at)
  FROM osp_private.estimat_slot_current_document c
  JOIN osp_private.estimat_vor_releases r ON r.id=c.release_id
  JOIN osp_private.estimat_vor_links l ON l.id=r.link_id
  WHERE c.slot_id=p_slot AND c.publication_id IS NOT NULL
    AND (p_scope IS NULL OR l.object_id=ANY(p_scope))
$$;

CREATE OR REPLACE VIEW osp_private.estimat_live_link_meta WITH (security_invoker = true) AS
SELECT l.id AS link_id, l.slot_id, l.tender_id, l.object_id, l.linked_at,
  jsonb_build_object(
    'linkId', l.id, 'slotId', l.slot_id, 'tenderId', l.tender_id, 'objectId', l.object_id,
    'projectId', l.project_id, 'estimateId', l.estimate_id, 'sourceVorId', l.source_vor_id,
    'sourceVorNo', l.source_vor_no, 'sourceName', l.source_name,
    'state', CASE WHEN l.state = 'active' AND c.link_id IS NULL THEN 'frozen' ELSE l.state END,
    'current', c.link_id IS NOT NULL, 'linkedAt', l.linked_at, 'endedAt', l.ended_at, 'endReason', l.end_reason,
    'linkedByName', l.linked_by_name,
    'source', CASE WHEN x.source_vor_id IS NOT NULL THEN jsonb_build_object(
      'status', x.status, 'errorCode', x.error_code, 'forceFull', x.force_full, 'checkedAt', x.checked_at, 'okAt', x.ok_at,
      'nextDueAt', x.next_due_at, 'contentToken', x.content_token, 'hashSchemaVersion', x.hash_schema_version,
      'currentRevisionId', x.current_revision_id, 'name', x.name, 'archived', x.archived,
      'deletionMarked', x.deletion_marked, 'hasPayload', x.payload IS NOT NULL,
      'intervalMultiplier', (SELECT CASE WHEN bool_and(k.tender_status = 'Приостановка тендера') THEN 3 ELSE 1 END
        FROM osp_private.estimat_live_current_links k WHERE k.source_vor_id = x.source_vor_id
          AND k.project_id = x.project_id AND k.estimate_id = x.estimate_id)
      ) ELSE NULL END,
    'acknowledgedToken', a.content_token, 'releasedToken', last_release.content_token,
    'lastReleaseId', last_release.id,
    'acknowledgedAt', CASE WHEN a.kind<>'start' AND l.ack_basis_id=a.id THEN a.created_at ELSE NULL END,
    'acknowledgedByName', CASE WHEN a.kind<>'start' AND l.ack_basis_id=a.id THEN au.full_name ELSE NULL END,
    'priceChanged', coalesce(x.price_token <> a.price_token, false),
    'releases', coalesce(rel.items, '[]'::jsonb)
  ) AS meta
FROM osp_private.estimat_vor_links l
LEFT JOIN osp_private.estimat_live_current_links c ON c.link_id = l.id
LEFT JOIN osp_private.estimat_live_sources x ON x.source_vor_id = c.source_vor_id
  AND x.project_id = c.project_id AND x.estimate_id = c.estimate_id
LEFT JOIN osp_private.estimat_vor_bases a ON a.link_id = l.id AND a.id = coalesce(l.ack_basis_id, l.start_basis_id)
LEFT JOIN public.user_roles au ON au.user_id=a.reviewed_by
LEFT JOIN osp_private.estimat_vor_releases last_release ON last_release.link_id = l.id
  AND last_release.id = l.last_release_id AND last_release.status = 'ready'
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('releaseId', r.id, 'seq', r.seq,
    'contentToken', r.content_token, 'generatorVersion', r.generator_version, 'fileSize', r.file_size,
    'createdAt', r.created_at, 'publishedAt', r.published_at, 'publishedBy', r.published_by,
    's3DocumentId', r.s3_document_id, 'empty', CASE WHEN r.publication_checked THEN r.publication_error IS NOT DISTINCT FROM 'empty' ELSE jsonb_array_length(rb.rows)=0 END,
    'publicationChecked', r.publication_checked, 'publicationError', r.publication_error,
    'createdByName', ru.full_name,
    'publications',coalesce((SELECT jsonb_agg(jsonb_build_object('publicationId',p.id,'releaseId',p.release_id,
      's3DocumentId',p.s3_document_id,'publishedAt',p.published_at,'publishedBy',p.published_by) ORDER BY p.published_at,p.id)
      FROM osp_private.estimat_vor_publications p WHERE p.release_id=r.id),'[]'::jsonb)) ORDER BY r.seq DESC) AS items
  FROM osp_private.estimat_vor_releases r JOIN osp_private.estimat_vor_bases rb ON rb.id=r.basis_id AND rb.link_id=r.link_id
  LEFT JOIN public.user_roles ru ON ru.user_id=r.created_by
  WHERE r.link_id = l.id AND r.status = 'ready'
) rel ON true;

CREATE OR REPLACE FUNCTION osp_private.estimat_live_read_tender(p_tender uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_context jsonb := osp_private.estimat_live_tender_context(p_tender);
  v_scope uuid[] := public.osp_object_scope();
BEGIN
  -- Отдельное право загрузки W: тот же STABLE снимок прав и охвата,
  -- не внешний ключ EstiMat. canEdit остаётся исходным OR tenders/vors.
  v_context := v_context || jsonb_build_object('canLoad', coalesce((v_context->>'canEdit')::boolean,false)
    AND coalesce(public.osp_can('tenders','edit'),false));
  RETURN v_context || jsonb_build_object('slots', coalesce((
    SELECT jsonb_agg(jsonb_build_object('slotId', s.id, 'name', s.name, 'targetVersion', s.row_version::text,
      'versionGroupId', s.version_group_id, 'estimateName', s.estimate_name, 'archivedAt', s.archived_at,
      'currentPublication', osp_private.estimat_current_publication_meta(s.id,v_scope),
      'links', coalesce(h.items, '[]'::jsonb)) ORDER BY s.created_at, s.id)
    FROM osp_private.tender_vor_slots s LEFT JOIN LATERAL (
      SELECT jsonb_agg(m.meta ORDER BY m.linked_at DESC, m.link_id) AS items
      FROM osp_private.estimat_live_link_meta m WHERE m.slot_id = s.id
        AND (v_scope IS NULL OR m.object_id = ANY(v_scope))
    ) h ON true
    WHERE s.tender_id = p_tender AND (h.items IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM osp_private.estimat_vor_links l WHERE l.slot_id = s.id))
  ), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_live_read_link(p_link uuid, p_baseline text, p_max_payload integer)
  RETURNS TABLE(meta jsonb, payload bytea, payload_sha256 text, payload_price_token text, payload_length integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_link osp_private.estimat_vor_links%ROWTYPE;
  v_context jsonb;
  v_scope uuid[];
BEGIN
  IF p_baseline IS NULL OR p_baseline NOT IN ('ack','release')
     OR p_max_payload IS NULL OR p_max_payload NOT BETWEEN 1 AND 67174400 THEN
    RAISE EXCEPTION USING ERRCODE = 'EM422', MESSAGE = 'invalid';
  END IF;
  BEGIN
    PERFORM osp_private.estimat_require('view');
  EXCEPTION WHEN SQLSTATE 'EM403' THEN
    RAISE EXCEPTION USING ERRCODE = 'EM403', MESSAGE = 'actor_forbidden';
  END;
  SELECT * INTO v_link FROM osp_private.estimat_vor_links WHERE id = p_link;
  v_scope := public.osp_object_scope();
  IF NOT FOUND OR (v_scope IS NOT NULL AND NOT coalesce(v_link.object_id = ANY(v_scope), false)) THEN
    RAISE EXCEPTION USING ERRCODE = 'EM404', MESSAGE = 'tender_not_found';
  END IF;
  v_context := osp_private.estimat_live_tender_context(v_link.tender_id);
  v_context := v_context || jsonb_build_object('canLoad', coalesce((v_context->>'canEdit')::boolean,false)
    AND coalesce(public.osp_can('tenders','edit'),false));
  RETURN QUERY SELECT jsonb_build_object('tender', v_context,
    'slot', jsonb_build_object('slotId', s.id, 'name', s.name, 'targetVersion', s.row_version::text,
      'versionGroupId', s.version_group_id, 'estimateName', s.estimate_name, 'archivedAt', s.archived_at,
      'currentPublication', osp_private.estimat_current_publication_meta(s.id,v_scope)),
    'link', m.meta, 'baseline', p_baseline,
    'basis', CASE WHEN a.id IS NOT NULL THEN jsonb_build_object('basisId', a.id, 'kind', a.kind,
      'contentToken', a.content_token, 'priceToken', a.price_token, 'hashSchemaVersion', a.hash_schema_version,
      'sourceName', a.source_name, 'sourceArchived', a.source_archived,
      'sourceDeletionMarked', a.source_deletion_marked, 'filters', a.filters, 'rows', a.rows,
      'reviewedBy', a.reviewed_by, 'createdAt', a.created_at) ELSE NULL END),
    CASE WHEN octet_length(x.payload) <= p_max_payload THEN x.payload ELSE NULL END,
    x.payload_sha256, x.price_token, octet_length(x.payload)
    FROM osp_private.estimat_vor_links l
    JOIN osp_private.tender_vor_slots s ON s.id = l.slot_id AND s.tender_id = l.tender_id
    JOIN osp_private.estimat_live_link_meta m ON m.link_id = l.id
    LEFT JOIN osp_private.estimat_live_current_links c ON c.link_id = l.id
    LEFT JOIN osp_private.estimat_live_sources x ON x.source_vor_id = c.source_vor_id
      AND x.project_id = c.project_id AND x.estimate_id = c.estimate_id
    LEFT JOIN osp_private.estimat_vor_releases r ON r.id = l.last_release_id AND r.link_id = l.id AND r.status = 'ready'
    LEFT JOIN osp_private.estimat_vor_bases a ON a.link_id = l.id
      AND a.id = CASE p_baseline WHEN 'ack' THEN coalesce(l.ack_basis_id, l.start_basis_id)
        ELSE coalesce(r.basis_id, l.start_basis_id) END
    WHERE l.id = p_link;
END
$$;
