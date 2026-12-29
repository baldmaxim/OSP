// Стенд «Заявок на ДС» перед обсуждением (20270424) на слепке схемы прода — для проверок обсуждения и переноса его файлов
// (tests/tender/dc-request-talk-db, request-file-move-db): Supabase и заготовка базы Яндекса. Это не копия прода.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, psqlAt, appliedAfter } from './stand.mjs'
import { candidateMigrations } from './rights.mjs'

const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')

// Слепок и миграции до обсуждения. Для базы Яндекса — заготовка закрытой схемы, охват и правило чтения файлов (20270120), журнал
// (20270121) и ветка ref_exchange (20270316) — в том виде, в каком правило стоит на проде.
export function prepareTalkStand(db, yandex) {
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  for (const m of candidateMigrations()) {
    psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
  }
  if (!yandex) return
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-dc-talk-'))
  try {
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      GRANT USAGE ON SCHEMA osp_private TO authenticated, service_role;
      CREATE TABLE osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;
      INSERT INTO osp_meta.policy_roles VALUES ('public', 's3_documents', 'portal_employee_all', ARRAY['authenticated']);`)
    const scope = read(file('migration', 'yandex', '20270120_object_scope_files.sql'))
    const cut = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)) + to.length)
    const run = (name, text) => {
      fs.writeFileSync(path.join(tmp, name), text)
      psqlAt(db.port, null, { file: path.join(tmp, name) })
    }
    run('scope.sql', scope.slice(0, scope.indexOf('-- ── 2. Договоры и привязанное к ним')))
    run('files.sql', `${cut(scope, 'CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270120', 'DO $scope$').replace(/DO \$scope\$$/, '')}\n`
      + `${cut(scope, 'DO $s3_read$', '$s3_read$;')}\n`
      + cut(scope, 'CREATE OR REPLACE FUNCTION public.s3_documents_user_guard()', 'EXECUTE FUNCTION public.s3_documents_user_guard();'))
    psqlAt(db.port, null, { file: file('migration', 'yandex', '20270121_audit_trail.sql') })
    const exchange = read(file('migration', 'yandex', '20270316_ref_exchange.sql'))
    run('exchange.sql', cut(exchange, 'CREATE TABLE IF NOT EXISTS osp_private.policy_backup_20270316', '$ref_s3$;'))
    // В базе Яндекса учётка одна и функции свои; здесь запросы идут ролью authenticated.
    psqlAt(db.port, 'GRANT EXECUTE ON FUNCTION public.psdc_actor() TO authenticated')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
