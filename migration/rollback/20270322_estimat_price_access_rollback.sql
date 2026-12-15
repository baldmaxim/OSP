-- Откат только Яндекс. Если выдачи существуют, отказываем, не теряя решения администратора.
-- После успешного отката запись миграции в osp_meta.schema_migrations удаляется отдельно.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL application_name = 'osp:internal';
LOCK TABLE public.role_permissions IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT osp_private.bypass() THEN
    RAISE EXCEPTION 'Откат права сметных цен EstiMat требует служебного пропуска';
  END IF;
  IF EXISTS (SELECT 1 FROM public.role_permissions WHERE section = 'estimat_prices' AND (can_view OR can_edit)) THEN
    RAISE EXCEPTION 'Откат запрещён: существуют выдачи права сметных цен EstiMat; данные не удаляются';
  END IF;
END
$$;
DROP FUNCTION IF EXISTS osp_private.estimat_price_view_allowed(uuid);
ALTER TABLE public.role_permissions DROP CONSTRAINT IF EXISTS estimat_price_view_only;
ALTER TABLE public.role_permissions DROP CONSTRAINT IF EXISTS estimat_price_role_fk;
ALTER TABLE public.role_permissions DROP COLUMN IF EXISTS estimat_price_role;
COMMIT;
