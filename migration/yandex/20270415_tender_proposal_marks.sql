-- Цвет шапки компании в сводной матрице «Сводных КП» (экран тендера; решение владельца 2026-12-24, № 11): таблица
-- tender_proposal_marks — тендер × компания (counterparty_id КП: строки участника тендера может не быть) × цвет
-- «зелёный / жёлтый / красный». «Без цвета» — удаление строки. Цвет один на тендер и компанию, общий для сотрудников.
--  • читает просмотр «Тендеров» (osp_can), пишет только правка «Тендеров»; подрядчику — ничего (оценочный цвет ему не
--    виден, поэтому он и не хранится в tender_counterparty_proposals, которую подрядчик читает);
--  • кто и когда менял — ставит база (updated_by, updated_at); имя автора для подсказки присылает клиент;
--  • правила по строкам действуют и на владельца (FORCE RLS), служебным операциям — пропуск osp_internal.
-- Только база Яндекса: прежнему порталу двойника нет (выбора цвета там не будет). Повтор безопасен.

CREATE TABLE IF NOT EXISTS public.tender_proposal_marks (
  tender_id uuid NOT NULL REFERENCES public.tenders(id) ON DELETE CASCADE,
  counterparty_id uuid NOT NULL REFERENCES public.counterparties(id) ON DELETE CASCADE,
  color text NOT NULL CHECK (color IN ('green', 'yellow', 'red')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid DEFAULT auth.uid(),
  updated_by_name text CHECK (updated_by_name IS NULL OR char_length(updated_by_name) <= 200),
  PRIMARY KEY (tender_id, counterparty_id)
);
COMMENT ON TABLE public.tender_proposal_marks IS
  'Цвет шапки компании в сводной матрице «Сводных КП»: тендер × компания × цвет; «без цвета» — строки нет. Только сотрудникам';

-- Автор и время — из базы: при повторном выборе цвета (upsert) значения по умолчанию не применяются.
CREATE OR REPLACE FUNCTION public.tender_proposal_marks_touch() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS tender_proposal_marks_touch ON public.tender_proposal_marks;
CREATE TRIGGER tender_proposal_marks_touch
  BEFORE INSERT OR UPDATE ON public.tender_proposal_marks
  FOR EACH ROW EXECUTE FUNCTION public.tender_proposal_marks_touch();

ALTER TABLE public.tender_proposal_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_proposal_marks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS osp_internal ON public.tender_proposal_marks;
CREATE POLICY osp_internal ON public.tender_proposal_marks FOR ALL TO PUBLIC
  USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));

-- Пропуск → да; иначе роль из токена и право раздела «Тендеры».
DROP POLICY IF EXISTS proposal_marks_read ON public.tender_proposal_marks;
CREATE POLICY proposal_marks_read ON public.tender_proposal_marks FOR SELECT TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'view'))) END);
DROP POLICY IF EXISTS proposal_marks_insert ON public.tender_proposal_marks;
CREATE POLICY proposal_marks_insert ON public.tender_proposal_marks FOR INSERT TO PUBLIC
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'edit'))) END);
DROP POLICY IF EXISTS proposal_marks_update ON public.tender_proposal_marks;
CREATE POLICY proposal_marks_update ON public.tender_proposal_marks FOR UPDATE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'edit'))) END)
  WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true
                   ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'edit'))) END);
DROP POLICY IF EXISTS proposal_marks_delete ON public.tender_proposal_marks;
CREATE POLICY proposal_marks_delete ON public.tender_proposal_marks FOR DELETE TO PUBLIC
  USING (CASE WHEN (SELECT osp_private.bypass()) THEN true
              ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_can('tenders', 'edit'))) END);

INSERT INTO osp_meta.policy_roles VALUES
  ('public', 'tender_proposal_marks', 'proposal_marks_read', ARRAY['authenticated']),
  ('public', 'tender_proposal_marks', 'proposal_marks_insert', ARRAY['authenticated']),
  ('public', 'tender_proposal_marks', 'proposal_marks_update', ARRAY['authenticated']),
  ('public', 'tender_proposal_marks', 'proposal_marks_delete', ARRAY['authenticated'])
ON CONFLICT (schema_name, table_name, policy_name) DO UPDATE SET roles = EXCLUDED.roles;
-- osp:allow table tender_proposal_marks authenticated=select,insert,update,delete
