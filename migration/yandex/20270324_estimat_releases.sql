-- Э7. Закрытая идемпотентность сотрудника и журнал уборки только неготовых объектов.
DO $$
BEGIN
  IF to_regclass('osp_private.estimat_vor_releases') IS NULL
     OR to_regprocedure('osp_private.estimat_inbound_replay_allowed(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Э7 требует каркаса живых ВОР и Э6а';
  END IF;
END
$$;

-- Ранее созданные готовые файлы не получают фиктивного подтверждения
-- совместимости. Новые ready всегда имеют проверенный результат генератора;
-- публикация не может обойти постоянный отказ (включая пустой архив).
ALTER TABLE osp_private.estimat_vor_releases ADD COLUMN IF NOT EXISTS publication_checked boolean NOT NULL DEFAULT false;
ALTER TABLE osp_private.estimat_vor_releases ADD COLUMN IF NOT EXISTS publication_error text;
DO $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='osp_private.estimat_vor_releases'::regclass
     AND conname='estimat_release_publication_check') THEN
    ALTER TABLE osp_private.estimat_vor_releases ADD CONSTRAINT estimat_release_publication_check CHECK (
      (NOT publication_checked OR status='ready') AND
      (publication_error IS NULL OR (publication_checked AND status='ready' AND published_at IS NULL
        AND publication_error IN ('empty','too_large','too_many','bid_position_limits')))
    );
  END IF;
END
$$;
CREATE OR REPLACE FUNCTION osp_private.estimat_release_publication_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, pg_temp SET application_name='osp:internal'
AS $$
DECLARE v_empty boolean;
BEGIN
  IF NEW.status='ready' AND OLD.status<>'ready' THEN
    SELECT jsonb_array_length(b.rows)=0 INTO v_empty FROM osp_private.estimat_vor_bases b
      WHERE b.id=NEW.basis_id AND b.link_id=NEW.link_id AND b.kind='release';
    IF NOT NEW.publication_checked OR v_empty IS NULL
       OR (NEW.publication_error IS NOT DISTINCT FROM 'empty') IS DISTINCT FROM v_empty THEN
      RAISE EXCEPTION 'Готовый выпуск требует проверенной совместимости и признака пустого состава' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.published_at IS NOT NULL AND OLD.published_at IS NULL
     AND (NOT NEW.publication_checked OR NEW.publication_error IS NOT NULL) THEN
    RAISE EXCEPTION 'Этот выпуск хранится только в архиве' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_release_publication_guard ON osp_private.estimat_vor_releases;
CREATE TRIGGER estimat_release_publication_guard BEFORE UPDATE ON osp_private.estimat_vor_releases
 FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_release_publication_guard();

CREATE TABLE IF NOT EXISTS osp_private.estimat_release_requests (
  actor_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  link_id uuid NOT NULL REFERENCES osp_private.estimat_vor_links(id) ON DELETE CASCADE,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  claim_id uuid NOT NULL,
  lease_until timestamptz,
  expires_at timestamptz NOT NULL,
  release_id uuid,
  http_status integer CHECK (http_status IN (200,201)),
  response jsonb,
  PRIMARY KEY (actor_id,idempotency_key),
  FOREIGN KEY (link_id,release_id) REFERENCES osp_private.estimat_vor_releases(link_id,id) ON DELETE CASCADE,
  CHECK ((lease_until IS NOT NULL AND http_status IS NULL AND response IS NULL AND expires_at>=lease_until)
      OR (lease_until IS NULL AND http_status IS NOT NULL AND release_id IS NOT NULL
          AND response IS NOT NULL AND jsonb_typeof(response)='object'))
);
CREATE INDEX IF NOT EXISTS estimat_release_requests_expiry_idx ON osp_private.estimat_release_requests(expires_at);

-- Успешный ответ не переписывается, не сокращаем TTL и не подменяем
-- отпечаток даже при смене арендатора. Каскад самого тендера допустим.
CREATE OR REPLACE FUNCTION osp_private.estimat_release_request_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, pg_temp SET application_name='osp:internal'
AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.lease_until IS NULL OR NEW.release_id IS NOT NULL THEN
      RAISE EXCEPTION 'Запрос выпуска сначала получает аренду' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN
    IF OLD.lease_until IS NULL AND OLD.expires_at>clock_timestamp()
      AND EXISTS(SELECT 1 FROM osp_private.estimat_vor_links WHERE id=OLD.link_id)
      AND EXISTS(SELECT 1 FROM osp_private.estimat_vor_releases WHERE id=OLD.release_id) THEN
      RAISE EXCEPTION 'Ответ выпуска хранится до истечения TTL' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
  IF (OLD.actor_id,OLD.idempotency_key,OLD.link_id,OLD.request_sha256)
      IS DISTINCT FROM (NEW.actor_id,NEW.idempotency_key,NEW.link_id,NEW.request_sha256)
      OR NEW.expires_at<OLD.expires_at
      OR (OLD.lease_until IS NULL AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'Отпечаток и успешный ответ выпуска неизменяемы' USING ERRCODE='23514';
  END IF;
  IF OLD.lease_until IS NOT NULL AND NEW.lease_until IS NULL THEN
    IF NEW.expires_at<statement_timestamp()+interval '24 hours' OR NOT EXISTS(
      SELECT 1 FROM osp_private.estimat_vor_releases r WHERE r.id=NEW.release_id AND r.link_id=NEW.link_id
        AND r.status='ready' AND r.publication_checked AND NEW.response->>'releaseId'=r.id::text
        AND NEW.response->>'linkId'=r.link_id::text AND NEW.response->>'targetVorId'=r.slot_id::text
    ) THEN RAISE EXCEPTION 'Успешный ответ требует своего готового выпуска и TTL' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS estimat_release_request_guard ON osp_private.estimat_release_requests;
CREATE TRIGGER estimat_release_request_guard BEFORE INSERT OR UPDATE OR DELETE ON osp_private.estimat_release_requests
 FOR EACH ROW EXECUTE FUNCTION osp_private.estimat_release_request_guard();

-- Без FK: при штатном физическом удалении тендера след незавершённой
-- передачи не пропадает вместе с pending. Готовый объект исключается из уборки
-- той же транзакцией, которая переводит выпуск в ready.
CREATE TABLE IF NOT EXISTS osp_private.estimat_release_orphans (
  release_id uuid PRIMARY KEY,
  tender_id uuid NOT NULL,
  slot_id uuid NOT NULL,
  s3_key text NOT NULL UNIQUE CHECK (s3_key = 'estimat-releases/'||tender_id::text||'/'||slot_id::text||'/'||release_id::text||'.xlsx'),
  lease_until timestamptz NOT NULL,
  next_due_at timestamptz NOT NULL,
  retain_until timestamptz NOT NULL,
  CHECK (retain_until>=lease_until)
);
CREATE INDEX IF NOT EXISTS estimat_release_orphans_due_idx ON osp_private.estimat_release_orphans(next_due_at,release_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['estimat_release_requests','estimat_release_orphans'] LOOP
    EXECUTE format('ALTER TABLE osp_private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE osp_private.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS osp_internal ON osp_private.%I',t);
    EXECUTE format('CREATE POLICY osp_internal ON osp_private.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))',t);
  END LOOP;
END
$$;

-- Восстановить след для незавершённых строк предыдущей версии, если были
-- тестовые выпуски до этой миграции. Ready никогда не попадает в журнал.
INSERT INTO osp_private.estimat_release_orphans(release_id,tender_id,slot_id,s3_key,lease_until,next_due_at,retain_until)
SELECT r.id,s.tender_id,s.id,format('estimat-releases/%s/%s/%s.xlsx',s.tender_id,s.id,r.id),
  r.created_at+interval '10 minutes',greatest(r.created_at+interval '1 hour',now()),
  greatest(r.created_at+interval '7 days',now()+interval '7 days')
FROM osp_private.estimat_vor_releases r JOIN osp_private.tender_vor_slots s ON s.id=r.slot_id
WHERE r.status IN ('pending','failed')
ON CONFLICT(release_id) DO NOTHING;

-- Вся проверка текущего + исторического объекта и выбор ready в одном
-- снимке. Ключ объекта возвращается только внутреннему подписывающему адаптеру.
CREATE OR REPLACE FUNCTION osp_private.estimat_release_download(p_release uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp SET application_name = 'osp:internal'
AS $$
DECLARE r record;
BEGIN
  PERFORM osp_private.estimat_require('view');
  SELECT x.id,x.seq,x.s3_key,x.link_id,x.slot_id,l.tender_id INTO r
    FROM osp_private.estimat_vor_releases x JOIN osp_private.estimat_vor_links l ON l.id=x.link_id
    WHERE x.id=p_release AND x.status='ready';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='release_not_found'; END IF;
  BEGIN
    PERFORM osp_private.estimat_inbound_replay_allowed(r.tender_id,r.link_id);
  EXCEPTION WHEN SQLSTATE 'EM404' THEN
    -- Не отличаем чужой готовый выпуск от отсутствующего/неготового.
    RAISE EXCEPTION USING ERRCODE='EM404',MESSAGE='release_not_found';
  END;
  RETURN jsonb_build_object('releaseId',r.id,'seq',r.seq,'s3Key',r.s3_key,'tenderId',r.tender_id,'slotId',r.slot_id);
END
$$;

CREATE OR REPLACE FUNCTION osp_private.estimat_release_replay(p_key uuid,p_sha text,p_now timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp SET application_name = 'osp:internal'
AS $$
DECLARE r record;
BEGIN
  PERFORM osp_private.estimat_require('view');
  SELECT q.request_sha256,q.http_status,q.response,q.link_id,l.tender_id,q.release_id INTO r
    FROM osp_private.estimat_release_requests q JOIN osp_private.estimat_vor_links l ON l.id=q.link_id
    JOIN osp_private.estimat_vor_releases x ON x.id=q.release_id AND x.link_id=q.link_id AND x.status='ready'
    WHERE q.actor_id=auth.uid() AND q.idempotency_key=p_key AND q.lease_until IS NULL AND q.expires_at>least(p_now,statement_timestamp());
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM osp_private.estimat_inbound_replay_allowed(r.tender_id,r.link_id);
  IF r.request_sha256<>p_sha THEN RAISE EXCEPTION USING ERRCODE='EM409',MESSAGE='idempotency_conflict'; END IF;
  RETURN jsonb_build_object('httpStatus',r.http_status,'body',r.response);
END
$$;

-- Только проверенные безопасные метаданные; состав, цены и ключ S3 не выдаём.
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
    'createdByName', ru.full_name) ORDER BY r.seq DESC) AS items
  FROM osp_private.estimat_vor_releases r JOIN osp_private.estimat_vor_bases rb ON rb.id=r.basis_id AND rb.link_id=r.link_id
  LEFT JOIN public.user_roles ru ON ru.user_id=r.created_by
  WHERE r.link_id = l.id AND r.status = 'ready'
) rel ON true;
