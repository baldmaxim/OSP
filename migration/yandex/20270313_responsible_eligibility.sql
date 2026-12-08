-- Кого можно назначать ответственным — настройка из /admin (решение владельца 08.12.2026: «В /dc-requests нужна возможность
-- выбора ответственных среди отдела ОТИЗ, но не только. В администрирование добавить возможность давать ролям и конкретным
-- людям назначение ответственного… Это нужно для всего выбора ответственного на сайте»). Этап А — три выбора заявки на ДС.
-- Тело (от «── 1.» до «── Права») — то же, что supabase/migrations/20270313_responsible_eligibility.sql.
--
--  • responsible_pickers — каталог выборов на сайте; responsible_eligibility — кого можно выбрать: роль или человек
--    (добавлен / исключён). Читает и пишет только администратор (шлюз: select/запись — admin; база — is_admin()).
--  • responsible_candidates(ключ) — список для выбора на странице (шлюз — правом просмотра раздела выбора или админу).
--  • dc_requests.responsible_user_id / responsible_name — ответственный заявки — пользователь портала; перенос по ФИО.
-- Правила «кто меняет» и list_*-функции не меняются. Нужны roles, contacts, user_roles, dc_requests, is_admin().
-- Проверка — 20270313_responsible_eligibility.check.sql, для прода — migration/backup/checks/20270313.sql; откат —
-- migration/rollback/20270313_responsible_eligibility_rollback.sql. Начальная настройка и перенос — один раз.
-- В нерабочее время: ALTER TABLE ненадолго блокирует заявки на ДС.

-- ── 1. Каталог выборов ────────────────────────────────────────────────────────────────────────────────
-- Те же ключи, что в src/utils/responsiblePickers.js. rights_section — раздел прав, чей просмотр нужен, чтобы получить список
-- (role_permissions.section). seeded_at — когда выбор получил начальную настройку: она заводится один раз, повтор миграции
-- снятое администратором не возвращает.
CREATE TABLE IF NOT EXISTS public.responsible_pickers (
  key text PRIMARY KEY,
  label text NOT NULL,
  section text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  rights_section text NOT NULL,
  seeded_at timestamptz,
  CONSTRAINT responsible_pickers_key_check CHECK (key ~ '^[a-z][a-z0-9_]{2,62}$')
);
COMMENT ON TABLE public.responsible_pickers IS
  'Выборы ответственного на сайте (ключ — как в src/utils/responsiblePickers.js); кого можно выбрать — responsible_eligibility';
COMMENT ON COLUMN public.responsible_pickers.seeded_at IS 'Когда миграция завела начальную настройку выбора (один раз)';

INSERT INTO public.responsible_pickers (key, label, section, sort_order, rights_section) VALUES
  ('dc_request_responsible', 'Ответственный заявки', 'Заявки на ДС', 110, 'dc_requests'),
  ('dc_request_submission_resp', 'Ответственный за статус ОКС', 'Заявки на ДС', 120, 'dc_requests'),
  ('dc_request_sto', 'Ответственный СТО', 'Заявки на ДС', 130, 'dc_requests')
ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, section = EXCLUDED.section, sort_order = EXCLUDED.sort_order,
  rights_section = EXCLUDED.rights_section;

-- ── 2. Кого можно выбрать ─────────────────────────────────────────────────────────────────────────────
-- Строка — роль (все её подтверждённые сотрудники) или человек: allow = true — добавлен лично, false — исключён (сильнее
-- роли). Пользователь — без внешнего ключа, как dc_requests.sto_user_id; роль — ссылкой на roles: переименовали ключ —
-- настройка следует, удалили роль — её строки уходят.
CREATE TABLE IF NOT EXISTS public.responsible_eligibility (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  picker_key text NOT NULL REFERENCES public.responsible_pickers(key) ON UPDATE CASCADE ON DELETE CASCADE,
  role text REFERENCES public.roles(key) ON UPDATE CASCADE ON DELETE CASCADE,
  user_id uuid,
  allow boolean NOT NULL DEFAULT true,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT responsible_eligibility_target_check CHECK ((role IS NULL) <> (user_id IS NULL)),
  CONSTRAINT responsible_eligibility_role_allow_check CHECK (role IS NULL OR allow)
);
CREATE UNIQUE INDEX IF NOT EXISTS responsible_eligibility_role_uniq
  ON public.responsible_eligibility (picker_key, role) WHERE role IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS responsible_eligibility_user_uniq
  ON public.responsible_eligibility (picker_key, user_id) WHERE user_id IS NOT NULL;
COMMENT ON TABLE public.responsible_eligibility IS
  'Кого можно выбрать ответственным: роль целиком или человек (allow — добавлен, нет — исключён). Ведёт администратор: /admin → «Ответственные»';

-- Начальная настройка — те же люди, что в выборах до миграции, один раз на выбор (seeded_at):
--  • «Ответственный за статус ОКС» — роли «Отдела по удорожанию» (ключ udoroj… или «удорож» в названии), как
--    isCostIncreaseRole страницы;
--  • «Ответственный СТО» — роли сметно-технического отдела (ключ sto… или «сметн» в названии), как list_sto_employees;
--  • «Ответственный заявки» — раньше «Инженер ОСП» справочника «Сотрудники» (должность): переходит на пользователей портала,
--    поэтому каждый такой человек, однозначно найденный по ФИО среди сотрудников портала, — лично. Не найденный в выбор не
--    попадает: его прежние назначения видны по «Сотрудникам», пока заявку не переназначат.
INSERT INTO public.responsible_eligibility (picker_key, role, created_by)
SELECT p.key, r.key, NULL
FROM public.responsible_pickers p
JOIN public.roles r ON r.key <> 'contractor'
  AND CASE p.key
        WHEN 'dc_request_submission_resp' THEN r.key ILIKE 'udoroj%' OR r.label ILIKE '%удорож%'
        WHEN 'dc_request_sto' THEN r.key ILIKE 'sto%' OR r.label ILIKE '%сметн%'
        ELSE false
      END
WHERE p.seeded_at IS NULL
ON CONFLICT DO NOTHING;

WITH eng AS (
  SELECT DISTINCT lower(regexp_replace(btrim(translate(c.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) AS nm
  FROM public.contacts c
  WHERE lower(btrim(c.position)) = 'инженер осп' AND nullif(btrim(c.full_name), '') IS NOT NULL
), emp AS (
  SELECT ur.user_id, lower(regexp_replace(btrim(translate(ur.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) AS nm
  FROM public.user_roles ur
  WHERE ur.is_approved AND ur.role <> 'contractor' AND ur.counterparty_id IS NULL AND nullif(btrim(ur.full_name), '') IS NOT NULL
), one AS (
  SELECT eng.nm, (array_agg(DISTINCT emp.user_id))[1] AS user_id
  FROM eng JOIN emp ON emp.nm = eng.nm OR left(emp.nm, length(eng.nm) + 1) = eng.nm || ' ' OR left(eng.nm, length(emp.nm) + 1) = emp.nm || ' '
  GROUP BY eng.nm
  HAVING count(DISTINCT emp.user_id) = 1
)
INSERT INTO public.responsible_eligibility (picker_key, user_id, allow, created_by)
SELECT p.key, one.user_id, true, NULL
FROM one JOIN public.responsible_pickers p ON p.key = 'dc_request_responsible' AND p.seeded_at IS NULL
ON CONFLICT DO NOTHING;

UPDATE public.responsible_pickers SET seeded_at = now()
WHERE seeded_at IS NULL AND key IN ('dc_request_responsible', 'dc_request_submission_resp', 'dc_request_sto');

-- ── 3. Список для выбора ──────────────────────────────────────────────────────────────────────────────
-- Подтверждённые сотрудники (не подрядчики), чья роль есть в настройке выбора или кто добавлен лично, кроме исключённых.
-- Только тому, кто видит раздел выбора (osp_can(rights_section, 'view'); администратору — всегда): общий вызов не отдаёт,
-- например, юристов договоров тому, у кого нет «Договоров». id, ФИО и роль, без почты и телефонов. Неизвестный ключ — пусто.
CREATE OR REPLACE FUNCTION public.responsible_candidates(p_picker text)
  RETURNS TABLE (user_id uuid, display_name text, role text, role_label text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT ur.user_id, coalesce(nullif(btrim(ur.full_name), ''), ur.email)::text, ur.role::text, r.label::text
  FROM public.user_roles ur
  LEFT JOIN public.roles r ON r.key = ur.role
  WHERE ur.is_approved AND ur.role <> 'contractor' AND ur.counterparty_id IS NULL
    AND (EXISTS (SELECT 1 FROM public.responsible_eligibility e WHERE e.picker_key = p_picker AND e.role = ur.role)
         OR EXISTS (SELECT 1 FROM public.responsible_eligibility e WHERE e.picker_key = p_picker AND e.user_id = ur.user_id AND e.allow))
    AND NOT EXISTS (SELECT 1 FROM public.responsible_eligibility e WHERE e.picker_key = p_picker AND e.user_id = ur.user_id AND NOT e.allow)
    AND EXISTS (SELECT 1 FROM public.responsible_pickers p WHERE p.key = p_picker AND public.osp_can(p.rights_section, 'view'))
  ORDER BY 2, 1
$$;
COMMENT ON FUNCTION public.responsible_candidates(text) IS
  'Кого можно выбрать ответственным в выборе p_picker (настройка — responsible_eligibility): id, ФИО, роль. Только тому, кто видит раздел выбора';

-- ── 4. Ответственный заявки на ДС — пользователь портала ──────────────────────────────────────────────
-- Решение владельца 08.12.2026: ответственный заявки — из пользователей портала (как ответственный СТО), а не из «Сотрудников».
-- responsible_user_id — пользователь, responsible_name — его ФИО на момент назначения. Перенос — один раз, при создании
-- колонки: контакт → сотрудник портала с тем же ФИО (без регистра, «ё» = «е», пробелы сжаты; полностью или началом по
-- словам), только если такой один. responsible_contact_id не трогается: не перенесённых страница показывает по нему.
DO $$
DECLARE
  v_first boolean := NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'dc_requests'
                                 AND column_name = 'responsible_user_id');
  v_moved integer := 0;
  v_left integer := 0;
BEGIN
  ALTER TABLE public.dc_requests
    ADD COLUMN IF NOT EXISTS responsible_user_id uuid,
    ADD COLUMN IF NOT EXISTS responsible_name text;
  IF NOT v_first THEN
    RETURN;
  END IF;

  WITH emp AS (
    SELECT ur.user_id, left(coalesce(nullif(btrim(ur.full_name), ''), ur.email), 300) AS display_name,
           lower(regexp_replace(btrim(translate(ur.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) AS nm
    FROM public.user_roles ur
    WHERE ur.is_approved AND ur.role <> 'contractor' AND ur.counterparty_id IS NULL AND nullif(btrim(ur.full_name), '') IS NOT NULL
  ), ct AS (
    SELECT c.id, lower(regexp_replace(btrim(translate(c.full_name, 'Ёё', 'Ее')), '\s+', ' ', 'g')) AS nm
    FROM public.contacts c
    WHERE nullif(btrim(c.full_name), '') IS NOT NULL
  ), one AS (
    SELECT ct.id AS contact_id, (array_agg(DISTINCT emp.user_id))[1] AS user_id, (array_agg(emp.display_name))[1] AS display_name
    FROM ct JOIN emp ON emp.nm = ct.nm OR left(emp.nm, length(ct.nm) + 1) = ct.nm || ' ' OR left(ct.nm, length(emp.nm) + 1) = emp.nm || ' '
    GROUP BY ct.id
    HAVING count(DISTINCT emp.user_id) = 1
  )
  UPDATE public.dc_requests d SET responsible_user_id = one.user_id, responsible_name = one.display_name
  FROM one WHERE d.responsible_contact_id = one.contact_id;
  GET DIAGNOSTICS v_moved = ROW_COUNT;
  SELECT count(*) INTO v_left FROM public.dc_requests WHERE responsible_contact_id IS NOT NULL AND responsible_user_id IS NULL;

  RAISE NOTICE 'Ответственный заявок на ДС: перенесено на пользователя портала %, осталось по «Сотрудникам» %', v_moved, v_left;
END
$$;

ALTER TABLE public.dc_requests DROP CONSTRAINT IF EXISTS dc_requests_responsible_name_check;
ALTER TABLE public.dc_requests ADD CONSTRAINT dc_requests_responsible_name_check
  CHECK ((responsible_user_id IS NOT NULL OR responsible_name IS NULL) AND char_length(responsible_name) <= 300);
CREATE INDEX IF NOT EXISTS dc_requests_responsible_user_idx ON public.dc_requests (responsible_user_id) WHERE responsible_user_id IS NOT NULL;
COMMENT ON COLUMN public.dc_requests.responsible_user_id IS
  'Ответственный заявки — пользователь портала (с 20270313; кого можно выбрать — responsible_candidates(''dc_request_responsible'')); responsible_contact_id — прежнее значение из «Сотрудников»';
COMMENT ON COLUMN public.dc_requests.responsible_name IS 'ФИО ответственного заявки на момент назначения';

-- ── Права ─────────────────────────────────────────────────────────────────────────────────────────────
-- Каталог и настройку видит и правит только администратор; страницы берут список через responsible_candidates.
ALTER TABLE public.responsible_pickers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.responsible_pickers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON public.responsible_pickers;
CREATE POLICY osp_internal ON public.responsible_pickers FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
DROP POLICY IF EXISTS responsible_pickers_admin_read ON public.responsible_pickers;
CREATE POLICY responsible_pickers_admin_read ON public.responsible_pickers FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.is_admin())) END);

ALTER TABLE public.responsible_eligibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.responsible_eligibility FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osp_internal ON public.responsible_eligibility;
CREATE POLICY osp_internal ON public.responsible_eligibility FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
DROP POLICY IF EXISTS responsible_eligibility_admin ON public.responsible_eligibility;
CREATE POLICY responsible_eligibility_admin ON public.responsible_eligibility FOR ALL TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.is_admin())) END)
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.is_admin())) END);

INSERT INTO osp_meta.policy_roles VALUES
  ('public', 'responsible_pickers', 'responsible_pickers_admin_read', ARRAY['authenticated']),
  ('public', 'responsible_eligibility', 'responsible_eligibility_admin', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;

-- osp:allow table responsible_pickers authenticated=select
-- osp:allow table responsible_eligibility authenticated=select,insert,update,delete
-- osp:allow rpc responsible_candidates authenticated
