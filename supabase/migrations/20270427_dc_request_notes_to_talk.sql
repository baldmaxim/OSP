-- «Заявки на ДС»: примечания заявок становятся сообщениями обсуждения (решения владельца 29.12.2026). База нового портала —
-- migration/yandex/20270427_dc_request_notes_to_talk.sql: разделы 1–4 те же, различается только раздел 5.
--
-- 1. В обсуждении — не больше одного сообщения «Примечание» на заявку (dc_request_comments.is_note). Оно повторяет
--    dc_requests.notes: переносится миграцией и дальше обновляется триггером, пока поле пишут прежняя страница и ключи API.
-- 2. Добавить, изменить или удалить такое сообщение не может ни сотрудник, ни ключ API; уходит только вместе с заявкой.
-- 3. Его и строки истории о примечании база не отдаёт сотрудникам, привязанным к объектам. Сама колонка dc_requests.notes
--    читается прямым запросом, как раньше.
-- Порядок выпуска: миграция, потом новая страница. Данные заявок не меняются. Повтор безопасен. Применять в нерабочее время.
-- Между миграцией и новой страницей, а в неперезагруженных вкладках и после, прежняя страница показывает перенесённые примечания
-- без подписи и непрочитанными, поэтому новую страницу выпускают сразу после миграции.
-- Проверка: migration/backup/checks/20270427.sql, откат — migration/rollback/20270427_dc_request_notes_to_talk_rollback.sql
-- (выполнять до отката 20270424).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── 1. Отметка «Примечание» ──────────────────────────────────────────────────────────────────────────
ALTER TABLE public.dc_request_comments ADD COLUMN IF NOT EXISTS is_note boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.dc_request_comments.is_note IS
  'Сообщение повторяет примечание заявки (dc_requests.notes): ведёт только база, не больше одного на заявку; автор — только в author_name, created_at — последняя правка';
CREATE UNIQUE INDEX IF NOT EXISTS dc_request_comments_note_idx ON public.dc_request_comments (request_id) WHERE is_note;

ALTER TABLE public.dc_request_comments DROP CONSTRAINT IF EXISTS dc_request_comments_body_check;
ALTER TABLE public.dc_request_comments ADD CONSTRAINT dc_request_comments_body_check
  CHECK (char_length(body) <= CASE WHEN is_note THEN 5000 ELSE 4000 END AND (char_length(body) >= 1 OR jsonb_array_length(attachments) > 0));
ALTER TABLE public.dc_request_comments DROP CONSTRAINT IF EXISTS dc_request_comments_note_check;
ALTER TABLE public.dc_request_comments ADD CONSTRAINT dc_request_comments_note_check
  CHECK (NOT is_note OR (author_user_id IS NULL AND jsonb_array_length(attachments) = 0));

-- ── 2. Защита отметки ────────────────────────────────────────────────────────────────────────────────
-- Отличить базу от клиента по значениям строки или по роли нельзя: в базе нового портала учётка одна, а служебный ключ проходит
-- мимо правил. Поэтому строка с отметкой принимается только изнутри триггера (глубина больше 1 — клиент её не задаёт) и только
-- с настройкой транзакции, которую зеркало ставит на время своей записи (через шлюз и PostgREST настройку не задать).
CREATE OR REPLACE FUNCTION public.dc_request_comments_note_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Уходит только вместе с заявкой: при каскадном удалении её строки уже нет.
    IF NOT EXISTS (SELECT 1 FROM public.dc_requests r WHERE r.id = OLD.request_id) THEN RETURN OLD; END IF;
  ELSIF pg_trigger_depth() > 1 AND NEW.is_note AND current_setting('osp.dc_note_mirror', true) = NEW.request_id::text THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Сообщение «Примечание» ведёт база по полю заявки: добавить, изменить или удалить его нельзя'
    USING ERRCODE = '42501', HINT = 'dc_request_note_locked';
END
$$;

-- На время переноса защита снята: таблица заперта этой же транзакцией до конца, чужой записи между ними нет.
DROP TRIGGER IF EXISTS dc_request_comments_note_insert ON public.dc_request_comments;
DROP TRIGGER IF EXISTS dc_request_comments_note_update ON public.dc_request_comments;
DROP TRIGGER IF EXISTS dc_request_comments_note_delete ON public.dc_request_comments;

-- Отметка автора и запрет удаления заявки с перепиской (20270424) — только для обычных сообщений; функции прежние. Примечание
-- перепиской не считается: кто мог удалить заявку с примечанием, может и теперь.
DROP TRIGGER IF EXISTS dc_request_comments_stamp ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_stamp
  BEFORE INSERT ON public.dc_request_comments
  FOR EACH ROW WHEN (NEW.is_note IS NOT TRUE) EXECUTE FUNCTION public.dc_request_comments_stamp();
DROP TRIGGER IF EXISTS dc_request_comments_keep ON public.dc_request_comments;
CREATE TRIGGER dc_request_comments_keep
  BEFORE DELETE ON public.dc_request_comments
  FOR EACH ROW WHEN (OLD.is_note IS NOT TRUE) EXECUTE FUNCTION public.dc_request_comments_keep();

-- ── 3. Зеркало поля «Примечание» ─────────────────────────────────────────────────────────────────────
-- Пишет прежняя страница или внешняя программа — сообщение обновляется само. Пустое поле сообщение не трогает. Работает и для
-- удалённой заявки; саму заявку не меняет. Права на запись заявки уже проверены, поэтому функция служебная.
CREATE OR REPLACE FUNCTION public.dc_requests_note_mirror() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF coalesce(NEW.notes, '') !~ '[^[:space:]]' THEN RETURN NULL; END IF;
  PERFORM set_config('osp.dc_note_mirror', NEW.id::text, true);
  INSERT INTO public.dc_request_comments (request_id, body, author_name, created_at, is_note)
  VALUES (NEW.id, NEW.notes,
          CASE WHEN v_uid IS NULL THEN 'API: внешняя программа'
               ELSE (SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), ''))
                     FROM public.user_roles ur WHERE ur.user_id = v_uid LIMIT 1) END,
          now(), true)
  ON CONFLICT (request_id) WHERE is_note
    DO UPDATE SET body = excluded.body, author_name = excluded.author_name, created_at = excluded.created_at;
  PERFORM set_config('osp.dc_note_mirror', '', true);
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS dc_requests_note_mirror_insert ON public.dc_requests;
CREATE TRIGGER dc_requests_note_mirror_insert
  AFTER INSERT ON public.dc_requests
  FOR EACH ROW WHEN (NEW.notes IS NOT NULL) EXECUTE FUNCTION public.dc_requests_note_mirror();
DROP TRIGGER IF EXISTS dc_requests_note_mirror_update ON public.dc_requests;
CREATE TRIGGER dc_requests_note_mirror_update
  AFTER UPDATE ON public.dc_requests
  FOR EACH ROW WHEN (NEW.notes IS DISTINCT FROM OLD.notes) EXECUTE FUNCTION public.dc_requests_note_mirror();

-- ── 4. Перенос накопленных примечаний ────────────────────────────────────────────────────────────────
-- Все заявки, и удалённые. Смотрится только последняя запись истории о примечании:
--   • в ней нынешний текст (без крайних пробелов) — автор и время из неё;
--   • в ней другой текст или пусто (поле потом меняли мимо истории: ключ, прямой запрос) — автор неизвестен, время записи: последняя
--     правка не раньше него. Более ранние записи не ищутся: подписать текст именем того, кто его не писал, нельзя;
--   • записи нет — автор неизвестен, время создания заявки.
-- Повтор не создаёт дублей и не трогает сообщение с тем же текстом.
INSERT INTO public.dc_request_comments AS c (request_id, body, author_name, created_at, is_note)
SELECT r.id, r.notes, CASE WHEN h.same THEN nullif(btrim(h.changed_by_name), '') END, coalesce(h.changed_at, r.created_at, now()), true
FROM public.dc_requests r
LEFT JOIN LATERAL (
  SELECT a.changed_by_name, a.changed_at,
         jsonb_typeof(a.new_value) = 'string'
         AND regexp_replace(a.new_value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g') = regexp_replace(r.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g') AS same
  FROM public.dc_request_audit_log a
  WHERE a.dc_request_id = r.id AND a.field_name = 'notes'
  ORDER BY a.changed_at DESC, a.id DESC LIMIT 1) h ON true
WHERE r.notes ~ '[^[:space:]]'
ON CONFLICT (request_id) WHERE is_note
  DO UPDATE SET body = excluded.body, author_name = excluded.author_name, created_at = excluded.created_at
  WHERE c.body IS DISTINCT FROM excluded.body;

CREATE TRIGGER dc_request_comments_note_insert
  BEFORE INSERT ON public.dc_request_comments
  FOR EACH ROW WHEN (NEW.is_note) EXECUTE FUNCTION public.dc_request_comments_note_guard();
CREATE TRIGGER dc_request_comments_note_update
  BEFORE UPDATE ON public.dc_request_comments
  FOR EACH ROW WHEN (OLD.is_note OR NEW.is_note) EXECUTE FUNCTION public.dc_request_comments_note_guard();
CREATE TRIGGER dc_request_comments_note_delete
  BEFORE DELETE ON public.dc_request_comments
  FOR EACH ROW WHEN (OLD.is_note) EXECUTE FUNCTION public.dc_request_comments_note_guard();

-- ── 5. Кому видно ────────────────────────────────────────────────────────────────────────────────────
-- К действующему правилу чтения (какое бы оно ни было) дописывается условие; запись новых строк — прежняя. Прежний текст — в
-- osp_private.policy_backup_20270427, откат возвращает его. Комментарием правила его хранить нельзя: load.sh переносит
-- комментарии раньше самих правил и на таком дампе остановился бы.
-- Закрытая схема в дамп «-n public» не попадает и PostgREST не видна.
CREATE SCHEMA IF NOT EXISTS osp_private;
CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270427 (
  table_name text NOT NULL,
  policy_name text NOT NULL,
  qual text NOT NULL,
  PRIMARY KEY (table_name, policy_name)
);
ALTER TABLE osp_private.policy_backup_20270427 ENABLE ROW LEVEL SECURITY;
DO $note_rules$
DECLARE
  x record;
  r record;
  v_found integer;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('dc_request_comments', 'is_note', $c$NOT is_note OR (SELECT public.dc_request_scope()) IS NULL$c$),
    ('dc_request_audit_log', $m$'notes'$m$, $c$field_name IS DISTINCT FROM 'notes' OR (SELECT public.dc_request_scope()) IS NULL$c$)
  ) v(tbl, marker, cond)
  LOOP
    v_found := 0;
    FOR r IN
      SELECT p.policyname, p.cmd, p.qual, p.with_check FROM pg_policies p
      WHERE p.schemaname = 'public' AND p.tablename = x.tbl AND p.permissive = 'PERMISSIVE' AND p.cmd IN ('ALL', 'SELECT')
        AND p.qual IS NOT NULL
    LOOP
      v_found := v_found + 1;
      CONTINUE WHEN position(x.marker in r.qual) > 0;   -- условие уже есть
      INSERT INTO osp_private.policy_backup_20270427 (table_name, policy_name, qual) VALUES (x.tbl, r.policyname, r.qual)
      ON CONFLICT (table_name, policy_name) DO UPDATE SET qual = excluded.qual;
      -- Правило «на всё» без своего условия записи проверяло бы запись тем же USING — оставляем ей прежнее.
      EXECUTE format('ALTER POLICY %I ON public.%I USING ((%s) AND (%s))', r.policyname, x.tbl, r.qual, x.cond)
        || CASE WHEN r.cmd = 'ALL' AND r.with_check IS NULL THEN format(' WITH CHECK (%s)', r.qual) ELSE '' END;
    END LOOP;
    IF v_found = 0 THEN RAISE EXCEPTION '%: нет правила чтения', x.tbl; END IF;
  END LOOP;
END
$note_rules$;

REVOKE ALL ON FUNCTION public.dc_requests_note_mirror() FROM PUBLIC, anon, authenticated;

COMMIT;
