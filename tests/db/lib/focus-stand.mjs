// Общая основа стенда «Контур.Фокус» (этап 2): слепок схемы прода (Docker) с мини-заготовкой базы Яндекса — закрытая схема osp_private
// (bypass, role_in), osp_meta, журналы действий 20270121, реестры, ключи API (20261111, 20270320, 20270327, 20270328) и «Обмен справочников»
// (20270316) — то есть база Яндекса ДО миграций 20270330 и 20270331. Дальше тест сам накатывает нужные миграции.
// Используют tests/db/counterparty-focus-db.test.mjs (схема) и tests/osp-api/focus-import-db.test.mjs (очередь и воркер).
// Нужны Docker и psql. Возвращает { db: { port, stop }, tmp } — каталог tmp тест удаляет сам.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, startSnapshot, psqlAt, appliedAfter } from './stand.mjs'
import { candidateMigrations } from './rights.mjs'

const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')

export function startFocusBaseStand() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-cf-db-'))
  const db = startSnapshot()
  try {
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    // Реестр СУ-10 берём из базы Яндекса (строки — в закрытой схеме): Supabase-варианты 20270224 и 20270227 пропускаем.
    for (const m of candidateMigrations()) {
      if (/^(20270224|20270227)_/.test(m)) continue
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE TABLE IF NOT EXISTS osp_meta.schema_migrations (name text PRIMARY KEY, sha256 text, applied_at timestamptz NOT NULL DEFAULT now(), tool_commit text);
      CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE OR REPLACE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;
      -- Матпредставления реестров — в закрытой схеме, как на базе Яндекса (load-single-owner.sql).
      ALTER MATERIALIZED VIEW public.supply_rates_registry_mv SET SCHEMA osp_private;
      ALTER MATERIALIZED VIEW public.kp_rates_registry_mv SET SCHEMA osp_private;
      INSERT INTO osp_meta.policy_roles VALUES ('public', 's3_documents', 'portal_employee_all', ARRAY['authenticated']) ON CONFLICT DO NOTHING;`)
    // 20270120: охват по объектам и правило чтения файлов (п. 1 и п. 3); политики таблиц в слепке — Supabase-вида.
    const scope = read(file('migration', 'yandex', '20270120_object_scope_files.sql'))
    const cut = (from, to) => scope.slice(scope.indexOf(from), scope.indexOf(to, scope.indexOf(from)) + (to.length || 0))
    fs.writeFileSync(path.join(tmp, 'scope-1.sql'), scope.slice(0, scope.indexOf('-- ── 2. Договоры и привязанное к ним')))
    fs.writeFileSync(path.join(tmp, 'scope-3.sql'), `${cut('CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270120', 'DO $scope$').replace(/DO \$scope\$$/, '')}\n`
      + cut('DO $s3_read$', '$s3_read$;'))
    fs.writeFileSync(path.join(tmp, 'scope-4.sql'), cut('-- ── 4. Незавершённые загрузки', '-- ── 5. Настройки разделов'))
    psqlAt(db.port, null, { file: path.join(tmp, 'scope-1.sql') })
    psqlAt(db.port, null, { file: path.join(tmp, 'scope-3.sql') })
    psqlAt(db.port, null, { file: path.join(tmp, 'scope-4.sql') })
    psqlAt(db.port, null, { file: file('migration', 'yandex', '20270121_audit_trail.sql') })
    // Начало каждого запроса шлюза (load-single-owner.sql): прежнее тело pre_request; миграция заменит его своим (предел записи и отмены).
    const single = read(file('migration', 'target', 'sql', 'load-single-owner.sql'))
    const preStart = single.indexOf('CREATE FUNCTION osp_private.pre_request()')
    psqlAt(db.port, single.slice(preStart, single.indexOf('END $$;', preStart) + 'END $$;'.length))
    // 20261203, п. 5: чёрный список закрывает учётки (триггер таблицы контрагентов) и признак учётки, заведённой регистрацией.
    const signup = read(file('migration', 'yandex', '20261203_contractor_signup.sql'))
    fs.writeFileSync(path.join(tmp, 'signup-5.sql'), `ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS self_registered boolean NOT NULL DEFAULT false;\n`
      + signup.slice(signup.indexOf('CREATE OR REPLACE FUNCTION osp_private.counterparty_closes_accounts()'),
        signup.indexOf('EXECUTE FUNCTION osp_private.counterparty_closes_accounts();') + 'EXECUTE FUNCTION osp_private.counterparty_closes_accounts();'.length))
    psqlAt(db.port, null, { file: path.join(tmp, 'signup-5.sql') })
    // Закрытая схема входа с одной связью организации (20270201): ограничение RESTRICT на контрагента и правило «только своя отметка».
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_auth;
      CREATE TABLE osp_auth.org_links (issuer text NOT NULL, su10_org_id uuid NOT NULL, counterparty_id uuid NOT NULL, PRIMARY KEY (issuer, su10_org_id),
        CONSTRAINT org_links_counterparty_fkey FOREIGN KEY (counterparty_id) REFERENCES public.counterparties (id) ON DELETE RESTRICT);
      ALTER TABLE osp_auth.org_links ENABLE ROW LEVEL SECURITY;
      ALTER TABLE osp_auth.org_links FORCE ROW LEVEL SECURITY;
      CREATE POLICY osp_auth_only ON osp_auth.org_links FOR ALL TO PUBLIC
        USING (current_setting('application_name', true) = 'osp:auth') WITH CHECK (current_setting('application_name', true) = 'osp:auth');
      -- Узлы Signal: ссылка на объект без внешнего ключа (20270228).
      CREATE TABLE osp_private.signal_nodes (node_id uuid PRIMARY KEY, object_id uuid);
      ALTER TABLE osp_private.signal_nodes ENABLE ROW LEVEL SECURITY;
      ALTER TABLE osp_private.signal_nodes FORCE ROW LEVEL SECURITY;
      CREATE POLICY osp_internal ON osp_private.signal_nodes FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));`)
    for (const m of ['20270224_supply_registry_import', '20270227_supply_registry_rate_details', '20270306_supply_registry_doc_lines', '20270313_object_gpr']) {
      psqlAt(db.port, null, { file: file('migration', 'yandex', `${m}.sql`) })
    }
    // Ключи API (20261111, 20270320, 20270327, 20270328) и «Обмен справочников» (20270316) — как на базе Яндекса до этапа 2.
    for (const m of ['20261111_api_keys', '20270320_estimat_api_key_scope', '20270327_api_keys_doc_review', '20270328_api_keys_tenders']) {
      psqlAt(db.port, null, { file: file('migration', 'yandex', `${m}.sql`) })
    }
    psqlAt(db.port, null, { file: file('migration', 'yandex', '20270316_ref_exchange.sql') })
    return { db, tmp }
  } catch (err) {
    db.stop()
    fs.rmSync(tmp, { recursive: true, force: true })
    throw err
  }
}
