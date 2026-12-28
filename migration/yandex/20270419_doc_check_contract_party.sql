-- «Заявки на проверку ДП/ДС»: сменили контрагента в заявке — документ «Реестра по договорам», заведённый из неё, меняет его вслед.
-- До этого договор создавался с контрагентом заявки (20270225, 20270228) и дальше жил сам: юрист исправлял подрядчика в заявке,
-- а договор и его ДС оставались у прежнего — чаще всего у одноимённой компании.
--
--  • Меняется только документ, где стоит прежний контрагент заявки или никто; кого-то третьего поставили в реестре — не трогаем.
--  • Договор — вместе со своими ДС с тем же прежним контрагентом. ДС — только если новый контрагент — сторона его договора.
--  • «Завершено» не меняется: подписанный документ правят в реестре. Причина — в «Истории» заявки.
--  • Ни один отказ не роняет сохранение заявки. Прошлые расхождения миграция не правит.
-- Повтор безопасен. Проверка — 20270419_doc_check_contract_party.check.sql, для прода — migration/backup/checks/ с тем же именем;
-- откат — migration/rollback/20270419_doc_check_contract_party_rollback.sql. Сайт от миграции не зависит.
-- В нерабочее время: создание триггера ненадолго блокирует доску ДП/ДС.

CREATE OR REPLACE FUNCTION public.doc_check_contract_party() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  k public.contracts%ROWTYPE;
  d record;
  v_num text := coalesce(to_jsonb(NEW) ->> 'request_number', '—');
  v_title text := public.doc_check_type_title(NEW.doc_type);
  v_old text;
  v_new text;
  v_name text;
  v_role text;
  v_stop text;
BEGIN
  SELECT * INTO k FROM public.contracts c WHERE c.doc_check_request_id = NEW.id AND c.deleted_at IS NULL;
  IF NOT FOUND OR k.counterparty_id IS NOT DISTINCT FROM NEW.counterparty_id THEN RETURN NULL; END IF;

  -- Название с ИНН: одноимённых компаний в реестре несколько.
  SELECT c.name || coalesce(' (ИНН ' || nullif(btrim(c.inn), '') || ')', '') INTO v_old FROM public.counterparties c WHERE c.id = k.counterparty_id;
  SELECT c.name || coalesce(' (ИНН ' || nullif(btrim(c.inn), '') || ')', '') INTO v_new FROM public.counterparties c WHERE c.id = NEW.counterparty_id;

  IF k.counterparty_id IS NOT NULL AND k.counterparty_id IS DISTINCT FROM OLD.counterparty_id THEN
    v_stop := 'в реестре стоит другой контрагент — ' || coalesce(v_old, '—');
  ELSIF k.status = 'completed' THEN
    v_stop := 'документ завершён, контрагента меняют в самом реестре';
  ELSIF k.record_type <> 'dp' AND NOT EXISTS (
    SELECT 1 FROM public.contracts r WHERE r.id = k.root_contract_id
      AND (r.counterparty_id = NEW.counterparty_id
           OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = r.id AND cc.counterparty_id = NEW.counterparty_id))) THEN
    v_stop := 'договор этого ДС заключён с другим контрагентом';
  END IF;
  IF v_stop IS NOT NULL THEN
    PERFORM public.doc_check_registry_note(NEW.id, 'registry_party_kept',
      jsonb_build_object('contract_id', k.id, 'display_id', k.display_id),
      'Контрагент документа реестра ID ' || k.display_id || ' не сменился: ' || v_stop);
    RETURN NULL;
  END IF;

  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;

  FOR d IN
    SELECT c.id, c.display_id, c.counterparty_id FROM public.contracts c
    WHERE c.deleted_at IS NULL
      AND (c.id = k.id
           OR (k.record_type = 'dp' AND k.counterparty_id IS NOT NULL AND c.root_contract_id = k.id
               AND c.counterparty_id = k.counterparty_id AND c.status <> 'completed'))
    ORDER BY (c.id <> k.id), c.display_id
  LOOP
    UPDATE public.contracts SET counterparty_id = NEW.counterparty_id WHERE id = d.id;
    INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
    VALUES (d.id, NEW.counterparty_id, coalesce((SELECT min(cc.sort_order) FROM public.contract_counterparties cc
                                                 WHERE cc.contract_id = d.id AND cc.counterparty_id = d.counterparty_id), 0))
    ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
    DELETE FROM public.contract_counterparties cc WHERE cc.contract_id = d.id AND cc.counterparty_id = d.counterparty_id;
    INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
    VALUES (d.id, 'field_updated', 'counterparty_id', to_jsonb(v_old), to_jsonb(v_new),
            'Контрагент: ' || coalesce(v_old, '—') || ' → ' || coalesce(v_new, '—') || ' (сменён в заявке «' || v_title || '» ID ' || v_num || ')',
            v_role, coalesce(v_name, 'Автоматически'));
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  PERFORM public.doc_check_registry_note(NEW.id, 'registry_party_kept',
    jsonb_build_object('contract_id', k.id, 'display_id', k.display_id, 'error', SQLERRM),
    'Контрагент документа реестра ID ' || coalesce(k.display_id::text, '—') || ' не сменился: ' || SQLERRM);
  RETURN NULL;
END
$$;

-- Имя — раньше doc_check_dp_conclusion_contract: документ меняет контрагента до смены статуса и юриста той же правкой.
DROP TRIGGER IF EXISTS doc_check_contract_party ON public.doc_check_requests;
CREATE TRIGGER doc_check_contract_party
  AFTER UPDATE OF counterparty_id ON public.doc_check_requests
  FOR EACH ROW
  WHEN (NEW.counterparty_id IS NOT NULL AND NEW.counterparty_id IS DISTINCT FROM OLD.counterparty_id AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION public.doc_check_contract_party();

-- ── Права ─────────────────────────────────────────────────────────────────────────────────────────────
-- Служебная — страница и шлюз её не вызывают.
REVOKE ALL ON FUNCTION public.doc_check_contract_party() FROM PUBLIC;
