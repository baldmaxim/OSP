-- «Заявки на ДС», доска: обсуждение в окне заявки (решения владельца 29.12.2026). Тело supabase/migrations/20270424_dc_request_talk.sql,
-- там же зачем и как: те же таблицы, функции и триггеры, иначе — только права под одну учётку:
--  • правила по строкам включены и действуют на владельца; служебные функции (SECURITY DEFINER) — с отметкой пропуска; отметка
--    сообщения и защита файлов — с правами вызывающего;
--  • охват — osp_object_scope() (20270120), общий для разделов;
--  • «прочитано» (dc_request_talk_reads) — доступ только служебным операциям: строки читают и пишут dc_request_talk_state / _mark;
--  • строки файлов: у файла обсуждения в правиле чтения s3_documents.portal_employee_all — своя ветка, раздел И заявка своего объекта
--    (прочие файлы заявок видит весь раздел, как раньше). Прежний текст правила — в osp_private.policy_backup_20270424.
-- Блокировки короткие (новые таблицы, триггеры и правило на s3_documents): применять в нерабочее время. Данные заявок и файлов не
-- меняются. Повтор безопасен. Проверка — 20270424_dc_request_talk.check.sql, откат — migration/rollback.

-- ── 1. Охват ─────────────────────────────────────────────────────────────────────────────────────────
-- Объекты вошедшего: NULL — все (администратор или сотрудник без привязки).
CREATE OR REPLACE FUNCTION public.dc_request_scope() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$ SELECT public.osp_object_scope() $$;

-- Заявка в охвате вошедшего: без привязки к объектам — да; с привязкой — объект заявки среди своих (заявка без объекта не видна).
CREATE OR REPLACE FUNCTION public.dc_request_in_scope(p_request uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT CASE WHEN x.s IS NULL THEN true
              ELSE EXISTS (SELECT 1 FROM public.dc_requests r WHERE r.id = p_request AND r.object_id = ANY (x.s)) END
  FROM (SELECT public.dc_request_scope() AS s) x
$$;

-- ── 2. Сообщения ─────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.dc_request_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.dc_requests(id) ON DELETE CASCADE,
  author_user_id uuid,
  author_name text,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT dc_request_comments_body_check
    CHECK (char_length(body) <= 4000 AND (char_length(body) >= 1 OR jsonb_array_length(attachments) > 0)),
  CONSTRAINT dc_request_comments_attachments_check
    CHECK (jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) <= 20)
);
CREATE INDEX IF NOT EXISTS dc_request_comments_request_idx ON public.dc_request_comments (request_id, created_at);
COMMENT ON TABLE public.dc_request_comments IS 'Обсуждение заявки на ДС: сообщения только добавляются';
COMMENT ON COLUMN public.dc_request_comments.request_id IS 'Заявка на ДС; переписка уходит вместе с ней';
COMMENT ON COLUMN public.dc_request_comments.author_user_id IS 'Автор — вошедший, ставит триггер; пусто — сообщение внешней программы (ключ API)';
COMMENT ON COLUMN public.dc_request_comments.author_name IS
  'Автор: ФИО (иначе почта) на момент сообщения, ставит триггер; у внешней программы — всегда с приставкой «API: »';
COMMENT ON COLUMN public.dc_request_comments.body IS 'Текст, до 4000 знаков; пустой — только у сообщения с файлами';
COMMENT ON COLUMN public.dc_request_comments.created_at IS 'Когда написано (время сервера)';
COMMENT ON COLUMN public.dc_request_comments.attachments IS
  'Файлы сообщения: снимок строк s3_documents (id, имя, тип, размер, sha256, ключ) — собирает триггер, не страница';

CREATE OR REPLACE FUNCTION public.dc_request_comments_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_list jsonb := CASE WHEN jsonb_typeof(NEW.attachments) = 'array' THEN NEW.attachments ELSE '[]'::jsonb END;
  v_ids uuid[];
  v_files jsonb := '[]'::jsonb;
  v_deleted timestamptz;
  d record;
BEGIN
  NEW.author_user_id := v_uid;
  IF v_uid IS NOT NULL THEN
    NEW.author_name := (SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), ''))
                        FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1);
  ELSE
    -- Внешняя программа (ключ API): подпись — её, но с приставкой, чтобы не выдать себя за сотрудника.
    NEW.author_name := 'API: ' || left(coalesce(nullif(btrim(regexp_replace(regexp_replace(coalesce(NEW.author_name, ''), '\s+', ' ', 'g'),
                                                                            '^ ?API: ?', '', 'i')), ''), 'внешняя программа'), 180);
  END IF;
  NEW.body := btrim(coalesce(NEW.body, ''));
  NEW.created_at := now();

  SELECT r.deleted_at INTO v_deleted FROM public.dc_requests r WHERE r.id = NEW.request_id;
  IF v_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'Заявка удалена: обсуждение только для чтения' USING ERRCODE = '42501', HINT = 'dc_request_deleted';
  END IF;

  -- Вложения: приходят id файлов (строкой или {"id": …}); записывается снимок строки файла из базы. Файл — этой заявки, из
  -- обсуждения, загружен самим автором и ещё ни в одном сообщении. Блокировка файла — та же, что у удаления черновика
  -- (s3_documents_dc_chat_guard): отправить и убрать один файл одновременно нельзя.
  SELECT coalesce(array_agg(x.id::uuid ORDER BY x.n), '{}') INTO v_ids
  FROM (SELECT CASE jsonb_typeof(e.v) WHEN 'string' THEN e.v #>> '{}' WHEN 'object' THEN e.v ->> 'id' END AS id, e.n
        FROM jsonb_array_elements(v_list) WITH ORDINALITY AS e(v, n)) x
  WHERE x.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  PERFORM pg_advisory_xact_lock(hashtextextended('dc_request_chat:' || q.id::text, 0))
  FROM (SELECT DISTINCT g.id FROM unnest(v_ids) AS g(id) ORDER BY g.id) q;
  FOR d IN
    SELECT s.id, s.owner_type, s.owner_id, s.doc_category, s.uploaded_by, s.file_name, s.mime_type, s.size_bytes, s.sha256, s.s3_key
    FROM unnest(v_ids) WITH ORDINALITY AS g(id, n)
    JOIN public.s3_documents s ON s.id = g.id
    ORDER BY g.n
  LOOP
    IF d.owner_type IS DISTINCT FROM 'dc_request' OR d.owner_id IS DISTINCT FROM NEW.request_id
       OR d.doc_category IS DISTINCT FROM 'dc_request_chat' OR d.uploaded_by IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'К сообщению прикладывается только свой файл этой заявки, загруженный для обсуждения'
        USING ERRCODE = '42501', HINT = 'dc_request_chat_file_foreign';
    END IF;
    IF v_files @> jsonb_build_array(jsonb_build_object('id', d.id))
       OR EXISTS (SELECT 1 FROM public.dc_request_comments c
                  WHERE c.request_id = NEW.request_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id))) THEN
      RAISE EXCEPTION 'Этот файл уже отправлен в обсуждении' USING ERRCODE = '23505', HINT = 'dc_request_chat_file_posted';
    END IF;
    v_files := v_files || jsonb_build_array(jsonb_build_object('id', d.id, 'file_name', d.file_name, 'mime_type', d.mime_type,
      'size_bytes', d.size_bytes, 'sha256', d.sha256, 's3_key', d.s3_key));
  END LOOP;
  IF jsonb_array_length(v_files) <> jsonb_array_length(v_list) THEN
    RAISE EXCEPTION 'Файл сообщения не найден — загрузите его заново' USING ERRCODE = '23503', HINT = 'dc_request_chat_file_missing';
  END IF;
  NEW.attachments := v_files;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS dc_request_comments_stamp ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_stamp
  BEFORE INSERT ON public.dc_request_comments
  FOR EACH ROW EXECUTE FUNCTION public.dc_request_comments_stamp();

-- Отправленные файлы — в историю заявки: кто, когда и сколько. Имён нет: историю читает весь раздел без охвата по объектам, а
-- обсуждение — только свои объекты. Прочие события истории по-прежнему пишет страница.
CREATE OR REPLACE FUNCTION public.dc_request_comments_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_role text := CASE WHEN NEW.author_user_id IS NULL THEN 'api'
                      ELSE (SELECT ur.role FROM public.user_roles ur WHERE ur.user_id = NEW.author_user_id LIMIT 1) END;
BEGIN
  INSERT INTO public.dc_request_audit_log
    (dc_request_id, event_type, field_name, old_value, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (NEW.request_id, 'file_attached', 'file', NULL,
          jsonb_build_object('category', 'dc_request_chat', 'comment_id', NEW.id, 'count', jsonb_array_length(NEW.attachments)),
          'В обсуждении, файлов: ' || jsonb_array_length(NEW.attachments), now(), v_role, coalesce(NEW.author_name, 'Пользователь'));
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS dc_request_comments_history ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_history
  AFTER INSERT ON public.dc_request_comments
  FOR EACH ROW WHEN (jsonb_array_length(NEW.attachments) > 0)
  EXECUTE FUNCTION public.dc_request_comments_history();

-- Сообщения уходят только вместе с заявкой, а её насовсем удаляет администратор (или служебная операция). Прежний портал даёт удалить
-- строку заявки любому сотруднику прямым запросом — с перепиской так нельзя.
CREATE OR REPLACE FUNCTION public.dc_request_comments_keep() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Заявку с обсуждением удаляет насовсем только администратор' USING ERRCODE = '42501', HINT = 'dc_request_talk_keep';
END
$$;

DROP TRIGGER IF EXISTS dc_request_comments_keep ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_keep
  BEFORE DELETE ON public.dc_request_comments
  FOR EACH ROW EXECUTE FUNCTION public.dc_request_comments_keep();

-- ── 3. Файлы обсуждения ──────────────────────────────────────────────────────────────────────────────
-- Только категория dc_request_chat заявок на ДС: прочие файлы заявок и файлы других разделов сюда не попадают (условия триггеров).
-- Запрет действует и без вошедшего: у ключа API его нет, а отправленный файл не должен менять и удалять никто.
CREATE OR REPLACE FUNCTION public.s3_documents_dc_chat_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_deleted timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'updated_at') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN RETURN NEW; END IF;
    IF OLD.owner_type = 'dc_request' AND OLD.doc_category = 'dc_request_chat' THEN
      RAISE EXCEPTION 'Файл из обсуждения изменить нельзя: переписка хранится как есть'
        USING ERRCODE = '42501', HINT = 'dc_request_chat_file_locked';
    END IF;
    RAISE EXCEPTION 'Файл нельзя перенести в обсуждение — его прикладывают к сообщению'
      USING ERRCODE = '42501', HINT = 'dc_request_chat_file_locked';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Прикладывает тот, кто видит раздел и заявку, — как пишет сообщение; к удалённой заявке — нельзя.
    SELECT r.deleted_at INTO v_deleted FROM public.dc_requests r WHERE r.id = NEW.owner_id;
    IF NOT FOUND OR v_deleted IS NOT NULL
       OR (v_uid IS NOT NULL AND NOT (public.osp_can('dc_requests', 'view') AND public.dc_request_in_scope(NEW.owner_id))) THEN
      RAISE EXCEPTION 'Файл в обсуждение прикладывает сотрудник, который видит заявку'
        USING ERRCODE = '42501', HINT = 'dc_request_chat_file_write';
    END IF;
    IF v_uid IS NOT NULL THEN NEW.uploaded_by := v_uid; END IF;
    RETURN NEW;
  END IF;

  -- Удаление. Заявку удалили насовсем (переписка ушла с ней): её файлы убирает администратор или служебная операция.
  PERFORM pg_advisory_xact_lock(hashtextextended('dc_request_chat:' || OLD.id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.dc_requests r WHERE r.id = OLD.owner_id) THEN
    IF v_uid IS NULL OR public.is_admin() THEN RETURN OLD; END IF;
  -- Свой неотправленный файл автор убрать может (у ключа API автора нет — файлы без автора). Раздел и охват проверяются до поиска
  -- сообщения: кому переписка не видна, тот не увидел бы, что файл отправлен.
  ELSIF OLD.uploaded_by IS NOT DISTINCT FROM v_uid
        AND (v_uid IS NULL OR (public.osp_can('dc_requests', 'view') AND public.dc_request_in_scope(OLD.owner_id)))
        AND NOT EXISTS (SELECT 1 FROM public.dc_request_comments c
                        WHERE c.request_id = OLD.owner_id AND c.attachments @> jsonb_build_array(jsonb_build_object('id', OLD.id))) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Файл из обсуждения удалить нельзя: переписка хранится как есть'
    USING ERRCODE = '42501', HINT = 'dc_request_chat_file_locked';
END
$$;

DROP TRIGGER IF EXISTS s3_documents_dc_chat_attach ON public.s3_documents;
CREATE TRIGGER s3_documents_dc_chat_attach
  BEFORE INSERT ON public.s3_documents
  FOR EACH ROW WHEN (NEW.owner_type = 'dc_request' AND NEW.doc_category = 'dc_request_chat')
  EXECUTE FUNCTION public.s3_documents_dc_chat_guard();
DROP TRIGGER IF EXISTS s3_documents_dc_chat_change ON public.s3_documents;
CREATE TRIGGER s3_documents_dc_chat_change
  BEFORE UPDATE ON public.s3_documents
  FOR EACH ROW WHEN ((OLD.owner_type = 'dc_request' AND OLD.doc_category = 'dc_request_chat')
                     OR (NEW.owner_type = 'dc_request' AND NEW.doc_category = 'dc_request_chat'))
  EXECUTE FUNCTION public.s3_documents_dc_chat_guard();
DROP TRIGGER IF EXISTS s3_documents_dc_chat_detach ON public.s3_documents;
CREATE TRIGGER s3_documents_dc_chat_detach
  BEFORE DELETE ON public.s3_documents
  FOR EACH ROW WHEN (OLD.owner_type = 'dc_request' AND OLD.doc_category = 'dc_request_chat')
  EXECUTE FUNCTION public.s3_documents_dc_chat_guard();

-- ── 4. «Прочитано» — у каждого своё ──────────────────────────────────────────────────────────────────
-- Строка на сотрудника: since — всё, что написано раньше, прочитано; seen — заявка → время (мс) самого позднего показанного
-- сообщения коллеги. Не больше 3000 отметок (самые давние уходят). Непрочитано — позже since, отметки заявки и своего
-- последнего сообщения в ней. Отличие от ДП/ДС: граница первого входа — создание учётки, а не «сейчас»: иначе сообщение,
-- написанное до первого захода коллеги в раздел, не подсветилось бы никогда.
CREATE TABLE IF NOT EXISTS public.dc_request_talk_reads (
  user_id uuid PRIMARY KEY,
  since timestamptz NOT NULL DEFAULT now(),
  seen jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dc_request_talk_reads_seen_check CHECK (jsonb_typeof(seen) = 'object')
);
COMMENT ON TABLE public.dc_request_talk_reads IS
  'Обсуждение заявок на ДС: что прочитал сотрудник (своё у каждого); пишут только dc_request_talk_state / _mark';

-- Граница нового читателя: создание учётки, не позже «сейчас»; неизвестно — всё непрочитано.
CREATE OR REPLACE FUNCTION public.dc_request_talk_since(p_user uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT least(coalesce((SELECT min(ur.created_at) FROM public.user_roles ur WHERE ur.user_id = p_user), to_timestamp(0)), now())
$$;

-- Отметки из запроса: ключ — id заявки, значение — мс не позже p_now; не больше 3000 самых поздних.
CREATE OR REPLACE FUNCTION public.dc_request_talk_clean(p_seen jsonb, p_now bigint) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(jsonb_object_agg(x.k, x.v), '{}'::jsonb)
  FROM (SELECT e.key AS k, least(floor((e.value #>> '{}')::numeric), p_now)::bigint AS v
        FROM jsonb_each(CASE WHEN jsonb_typeof(p_seen) = 'object' THEN p_seen ELSE '{}'::jsonb END) e
        WHERE e.key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND jsonb_typeof(e.value) = 'number' AND (e.value #>> '{}')::numeric >= 0
        ORDER BY 2 DESC, 1
        LIMIT 3000) x
$$;

-- Отметки вошедшего: { since: мс, seen: { заявка: мс } }. Первый вызов заводит строку (p_since, p_seen — если страница их
-- прислала); дальше параметры не меняют ничего. Без вошедшего (ключ API) — отказ: отметок у него нет.
CREATE OR REPLACE FUNCTION public.dc_request_talk_state(p_since bigint DEFAULT NULL, p_seen jsonb DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now bigint := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  r record;
BEGIN
  IF v_uid IS NULL OR NOT public.osp_can('dc_requests', 'view') THEN
    RAISE EXCEPTION 'Нет доступа к заявкам на ДС' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.dc_request_talk_reads (user_id, since, seen)
  VALUES (v_uid, CASE WHEN p_since IS NULL THEN public.dc_request_talk_since(v_uid)
                      ELSE to_timestamp(least(greatest(p_since, 0), v_now) / 1000.0) END,
          public.dc_request_talk_clean(p_seen, v_now))
  ON CONFLICT (user_id) DO NOTHING;
  SELECT t.since, t.seen INTO r FROM public.dc_request_talk_reads t WHERE t.user_id = v_uid;
  RETURN jsonb_build_object('since', floor(extract(epoch FROM r.since) * 1000)::bigint, 'seen', r.seen);
END
$$;

-- Сообщения коллег заявки показаны до p_at (мс) включительно: отметка растёт, назад не идёт, не позже «сейчас». Заявка — та,
-- что видна вошедшему (раздел и охват по объектам). Ответ — отметка заявки (мс); заявка не видна — NULL.
CREATE OR REPLACE FUNCTION public.dc_request_talk_mark(p_request uuid, p_at bigint) RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now bigint := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  v_at bigint := least(greatest(coalesce(p_at, 0), 0), v_now);
  v_key text := p_request::text;
  v_seen jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.osp_can('dc_requests', 'view') THEN
    RAISE EXCEPTION 'Нет доступа к заявкам на ДС' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.dc_requests q WHERE q.id = p_request) OR NOT public.dc_request_in_scope(p_request) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.dc_request_talk_reads AS t (user_id, since, seen)
  VALUES (v_uid, public.dc_request_talk_since(v_uid), jsonb_build_object(v_key, v_at))
  ON CONFLICT (user_id) DO UPDATE
    SET seen = t.seen || jsonb_build_object(v_key, greatest(v_at, coalesce((t.seen ->> v_key)::numeric, 0)::bigint)),
        updated_at = now()
  RETURNING t.seen INTO v_seen;
  IF (SELECT count(*) FROM jsonb_object_keys(v_seen)) > 3200 THEN
    UPDATE public.dc_request_talk_reads SET seen = public.dc_request_talk_clean(seen, v_now) WHERE user_id = v_uid;
  END IF;
  RETURN (v_seen ->> v_key)::bigint;
END
$$;

-- ── 5. Строки файлов обсуждения — в пределах охвата ──────────────────────────────────────────────────
-- Правило чтения сотрудника — CASE по владельцу файла (20270120). Перед веткой 'dc_request' вставляется ветка для файлов обсуждения;
-- остальной текст правила не пересобирается. Опорный фрагмент должен встретиться ровно один раз, иначе ошибка и ничего не меняется.
CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270424 (
  table_name text NOT NULL,
  policy_name text NOT NULL,
  qual text,
  with_check text,
  PRIMARY KEY (table_name, policy_name)
);
ALTER TABLE osp_private.policy_backup_20270424 ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.policy_backup_20270424 FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON osp_private.policy_backup_20270424;
CREATE POLICY osp_internal ON osp_private.policy_backup_20270424 FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

DO $dc_chat_s3$
DECLARE
  v_qual text;
  v_check text;
  v_anchor constant text := $a$(WHEN\s+'dc_request'::text\s+THEN)$a$;
  v_found integer;
BEGIN
  SELECT p.qual, p.with_check INTO v_qual, v_check FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 's3_documents' AND p.policyname = 'portal_employee_all';
  IF NOT FOUND OR v_qual IS NULL THEN RAISE EXCEPTION 's3_documents: нет правила portal_employee_all'; END IF;
  IF v_qual ~ $h$'dc_request_chat'::text$h$ THEN RETURN; END IF;   -- ветка уже есть
  SELECT count(*) INTO v_found FROM regexp_matches(v_qual, v_anchor, 'g');
  IF v_found <> 1 THEN
    RAISE EXCEPTION 's3_documents: в правиле portal_employee_all опорный фрагмент встречается % раз (нужен один) — правило не изменено', v_found;
  END IF;
  INSERT INTO osp_private.policy_backup_20270424 (table_name, policy_name, qual, with_check)
  VALUES ('s3_documents', 'portal_employee_all', v_qual, v_check) ON CONFLICT (table_name, policy_name) DO NOTHING;
  EXECUTE format('ALTER POLICY portal_employee_all ON public.s3_documents USING (%s)',
    regexp_replace(v_qual, v_anchor,
      $r$WHEN CASE WHEN doc_category = 'dc_request_chat'::text THEN 'dc_request'::text END THEN (SELECT public.osp_can('dc_requests', 'view'))
         AND ((SELECT public.dc_request_scope()) IS NULL OR public.dc_request_in_scope(owner_id)) \1$r$));
END
$dc_chat_s3$;

-- ── Права под одну учётку ────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.dc_request_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dc_request_comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON public.dc_request_comments;
CREATE POLICY osp_internal ON public.dc_request_comments FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
-- Пропуск → да; иначе роль из токена, раздел и заявка своего объекта.
DROP POLICY IF EXISTS dc_request_comments_read ON public.dc_request_comments;
CREATE POLICY dc_request_comments_read ON public.dc_request_comments FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('dc_requests', 'view'))
                    AND ((SELECT public.dc_request_scope()) IS NULL
                         OR EXISTS (SELECT 1 FROM public.dc_requests r
                                    WHERE r.id = request_id AND r.object_id = ANY ((SELECT public.dc_request_scope())::uuid[])))) END);
DROP POLICY IF EXISTS dc_request_comments_insert ON public.dc_request_comments;
CREATE POLICY dc_request_comments_insert ON public.dc_request_comments FOR INSERT TO PUBLIC
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('dc_requests', 'view'))
                         AND ((SELECT public.dc_request_scope()) IS NULL
                              OR EXISTS (SELECT 1 FROM public.dc_requests r
                                         WHERE r.id = request_id AND r.object_id = ANY ((SELECT public.dc_request_scope())::uuid[])))) END);

ALTER TABLE public.dc_request_talk_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dc_request_talk_reads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON public.dc_request_talk_reads;
CREATE POLICY osp_internal ON public.dc_request_talk_reads FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

INSERT INTO osp_meta.policy_roles VALUES
  ('public', 'dc_request_comments', 'dc_request_comments_read', ARRAY['authenticated']),
  ('public', 'dc_request_comments', 'dc_request_comments_insert', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;

REVOKE ALL ON FUNCTION public.dc_request_comments_history() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dc_request_talk_since(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dc_request_talk_clean(jsonb, bigint) FROM PUBLIC;
-- osp:allow table dc_request_comments authenticated=select,insert
-- osp:allow rpc dc_request_talk_state authenticated
-- osp:allow rpc dc_request_talk_mark authenticated
