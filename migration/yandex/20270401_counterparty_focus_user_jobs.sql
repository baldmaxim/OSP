-- «Контур.Фокус» в карточке контрагента, этап 3 (только база Яндекса; план .local/draft-counterparty-focus-stage3-2026-12-18.md, ред. 5,
-- §2 п. 1, 3 и 5). Очередь заданий импорта XLSX (20270330) принимает второго владельца — сотрудника портала.
--
--   1. Владелец задания. Раньше им мог быть только ключ API (api_key_id NOT NULL). Теперь у задания ровно один владелец: ключ API
--      либо сотрудник (user_id → auth.users). У задания сотрудника хранится способ входа, которым оно поставлено (owner_auth_source:
--      password — вход паролем ОСП, keycloak — вход через СУ-10; значения auth_source сессии, 20270112), а для входа СУ-10 ещё
--      связь с СУ-10 на момент постановки: издатель, субъект и идентификатор допуска (owner_kc_issuer, owner_kc_subject,
--      owner_access_grant, osp_auth.identity_links.access_grant из 20270402). Воркер сверяет их со свежим состоянием при применении:
--      отозванный допуск закрывает задание, а не пишет отчёт. У задания ключа API все четыре поля пусты. Согласованность — CHECK.
--      Удаление учётки удаляет её задания (ON DELETE CASCADE, как удаление ключа API удаляет задания ключа): запись о задании не
--      переживает владельца. Во время применения строка задания держится под FOR UPDATE, и удаление учётки ждёт конца транзакции
--      применения — но только пока применение само не ждёт блокировку строки учётки или прав (auth.users, user_roles, права и роли) ПОСЛЕ
--      строки задания: каскад держит строку учётки и ждёт строку задания, а применение держит строку задания и ждало бы учётку — взаимная
--      блокировка (40P01). Поэтому воркер заданий сотрудников (шаг S3) читает учётку, права и роль без блокировки или берёт их FOR SHARE NOWAIT;
--      хранилище очереди на 40P01 и 55P03 отвечает штатным busy (откат транзакции и повтор позже). Во время разбора задание просто исчезает,
--      и воркер получает штатное «захват потерян» (строка не найдена под блокировкой) — без ошибки и без записи в карточки. SET NULL нарушил бы
--      «ровно один владелец», NO ACTION запретил бы удалять учётку на срок хранения заданий.
--   2. Ключ повтора уникален отдельно у каждого типа владельца: прежний индекс (api_key_id, idempotency_key) не меняется, рядом —
--      (user_id, idempotency_key). Ключ одного сотрудника не конфликтует ни с тем же ключом другого сотрудника, ни с ключом API.
--      Индекс (user_id, status) — для квоты сотрудника и для каскадного удаления по учётке.
--   3. Журнал базы (osp_private.data_audit_log, 20270121). Функция osp_private.data_audit_row() (версия 20270330) дополняется ID
--      задания импорта: если транзакция выставила параметр osp.focus_import_job (set_config(..., true)) значением UUID, запись об
--      изменении карточки (public.counterparties) получает ключ _focus_import_job рядом с _hidden_columns. Отдельной колонки в журнале
--      нет, ID лежит в changes (jsonb) — как и список имён скрытых столбцов. Значения скрытых полей отчёта в журнал по-прежнему не
--      попадают. Не UUID или пустое значение — ключа нет, запись карточки не ломается. Параметр выставляет хранилище очереди (воркер) перед
--      пакетной записью; ключ в журнале — указание на задание, а не доказательство: задание ищут в osp_private.counterparty_focus_import_jobs
--      (там же — владелец, файл и итог, пока не истёк срок хранения).
-- Данные не меняются: прежние задания остаются заданиями ключей API. Повтор безопасен. Проверка — 20270401_counterparty_focus_user_jobs.check.sql,
-- откат — migration/rollback.

-- ── 1. Владелец задания ───────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE osp_private.counterparty_focus_import_jobs ALTER COLUMN api_key_id DROP NOT NULL;

ALTER TABLE osp_private.counterparty_focus_import_jobs
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS owner_auth_source text,
  ADD COLUMN IF NOT EXISTS owner_kc_issuer text,
  ADD COLUMN IF NOT EXISTS owner_kc_subject uuid,
  ADD COLUMN IF NOT EXISTS owner_access_grant uuid;

COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.api_key_id IS 'Владелец — ключ API (внешний приём); у задания сотрудника пуст';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.user_id IS 'Владелец — сотрудник портала (внутренний приём); у задания ключа API пуст; удаление учётки удаляет задание';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.owner_auth_source IS 'Способ входа сотрудника при постановке: password или keycloak (auth_source сессии); только у заданий сотрудника';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.owner_kc_issuer IS 'Издатель СУ-10 входа сотрудника при постановке (только owner_auth_source = keycloak)';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.owner_kc_subject IS 'Субъект СУ-10 входа сотрудника при постановке (только owner_auth_source = keycloak)';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.owner_access_grant IS 'Идентификатор допуска СУ-10 на момент постановки: смена допуска закрывает задание (только owner_auth_source = keycloak)';
COMMENT ON COLUMN osp_private.counterparty_focus_import_jobs.idempotency_key IS 'Idempotency-Key запроса; уникален в пределах владельца (ключа API или сотрудника)';

-- Ровно один владелец; способ входа и связь с СУ-10 — только у сотрудника и согласованно с видом входа.
ALTER TABLE osp_private.counterparty_focus_import_jobs DROP CONSTRAINT IF EXISTS counterparty_focus_import_jobs_owner_check;
ALTER TABLE osp_private.counterparty_focus_import_jobs ADD CONSTRAINT counterparty_focus_import_jobs_owner_check
  CHECK (num_nonnulls(api_key_id, user_id) = 1);
ALTER TABLE osp_private.counterparty_focus_import_jobs DROP CONSTRAINT IF EXISTS counterparty_focus_import_jobs_owner_source_check;
ALTER TABLE osp_private.counterparty_focus_import_jobs ADD CONSTRAINT counterparty_focus_import_jobs_owner_source_check
  CHECK (owner_auth_source IS NULL OR owner_auth_source IN ('password', 'keycloak'));
ALTER TABLE osp_private.counterparty_focus_import_jobs DROP CONSTRAINT IF EXISTS counterparty_focus_import_jobs_owner_fields_check;
ALTER TABLE osp_private.counterparty_focus_import_jobs ADD CONSTRAINT counterparty_focus_import_jobs_owner_fields_check CHECK (
  CASE
    WHEN user_id IS NULL THEN num_nonnulls(owner_auth_source, owner_kc_issuer, owner_kc_subject, owner_access_grant) = 0
    WHEN owner_auth_source = 'keycloak' THEN owner_kc_issuer IS NOT NULL AND owner_kc_issuer <> '' AND owner_kc_subject IS NOT NULL AND owner_access_grant IS NOT NULL
    WHEN owner_auth_source = 'password' THEN num_nonnulls(owner_kc_issuer, owner_kc_subject, owner_access_grant) = 0
    ELSE false
  END
);

-- ── 2. Индексы ────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Повтор запроса с тем же Idempotency-Key у того же сотрудника — одно задание. Прежний индекс (api_key_id, idempotency_key) остаётся.
CREATE UNIQUE INDEX IF NOT EXISTS counterparty_focus_import_jobs_user_idem_idx
  ON osp_private.counterparty_focus_import_jobs (user_id, idempotency_key) WHERE user_id IS NOT NULL AND idempotency_key IS NOT NULL;
-- Квота активных заданий сотрудника и поиск заданий при удалении учётки.
CREATE INDEX IF NOT EXISTS counterparty_focus_import_jobs_user_quota_idx
  ON osp_private.counterparty_focus_import_jobs (user_id, status) WHERE user_id IS NOT NULL;

-- Правила по строкам и выдачи остаются как в 20270330: FORCE RLS, единственное правило — служебный пропуск, никому ничего не выдано.

-- ── 3. Журнал базы: ID задания импорта ─────────────────────────────────────────────────────────────────────────────────────
-- Тело — версия 20270330 плюс ключ _focus_import_job. Привязка триггеров не меняется (CREATE OR REPLACE сохраняет её).
CREATE OR REPLACE FUNCTION osp_private.data_audit_row() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_changes jsonb;
  v_row uuid;
  v_skip text[] := ARRAY['updated_at', 'row_version'];
  v_hide text[] := CASE WHEN TG_NARGS > 0 THEN TG_ARGV ELSE ARRAY[]::text[] END;
  v_hidden text[];
  v_job text := nullif(current_setting('osp.focus_import_job', true), '');
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(n.key, jsonb_build_array(o.value, n.value)) FILTER (WHERE NOT (n.key = ANY (v_hide))),
           array_agg(n.key ORDER BY n.key COLLATE "C") FILTER (WHERE n.key = ANY (v_hide))
      INTO v_changes, v_hidden
      FROM jsonb_each(to_jsonb(NEW)) n
      JOIN jsonb_each(to_jsonb(OLD)) o ON o.key = n.key
     WHERE n.value IS DISTINCT FROM o.value AND NOT (n.key = ANY (v_skip));
    v_row := NEW.id;
  ELSIF TG_OP = 'INSERT' THEN
    v_changes := to_jsonb(NEW) - v_hide;
    SELECT array_agg(h ORDER BY h COLLATE "C") INTO v_hidden FROM unnest(v_hide) h WHERE coalesce(jsonb_typeof(to_jsonb(NEW) -> h), 'null') <> 'null';
    v_row := NEW.id;
  ELSE
    v_changes := to_jsonb(OLD) - v_hide;
    SELECT array_agg(h ORDER BY h COLLATE "C") INTO v_hidden FROM unnest(v_hide) h WHERE coalesce(jsonb_typeof(to_jsonb(OLD) -> h), 'null') <> 'null';
    v_row := OLD.id;
  END IF;
  -- Исключённые столбцы — только именами, без значений.
  IF v_hidden IS NOT NULL THEN
    v_changes := coalesce(v_changes, '{}'::jsonb) || jsonb_build_object('_hidden_columns', to_jsonb(v_hidden));
  END IF;
  IF v_changes IS NULL THEN RETURN NULL; END IF;
  -- Запись о карточке в транзакции задания импорта называет задание (параметр выставляет воркер). Только UUID: прочее игнорируется,
  -- чтобы чужое значение параметра не ломало правку карточки.
  IF TG_TABLE_NAME = 'counterparties' AND v_job ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_changes := v_changes || jsonb_build_object('_focus_import_job', lower(v_job));
  END IF;
  PERFORM osp_private.data_audit_write(TG_TABLE_NAME, v_row, TG_OP, auth.uid(),
                                       current_setting('application_name', true), v_changes);
  RETURN NULL;
END
$$;
