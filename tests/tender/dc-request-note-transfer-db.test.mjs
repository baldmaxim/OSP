// «Заявки на ДС»: примечания → сообщения обсуждения (миграция 20270427_dc_request_notes_to_talk, решения владельца 29.12.2026) на слепке
// схемы прода. Люди, заявки и тексты вымышленные. Одни и те же проверки — на двух стендах:
//   • «Supabase» — supabase/migrations/20270427…;
//   • «база Яндекса» — тот же слепок с заготовкой закрытой схемы (как dc-request-talk-db) и migration/yandex/20270427….
//     Это не копия прода: роли и загрузка настоящими инструментами переноса — tests/db/yandex-migrations.test.mjs (нужна копия).
// Что держит база:
//   • непустое примечание каждой заявки, и удалённой, — одно сообщение с отметкой; время — из истории, автор — только если в
//     последней записи нынешний текст;
//   • записанное потом (прежняя страница, ключ API) попадает в то же сообщение; очистка поля сообщение оставляет;
//   • отметку не поставить, не снять и сообщение не изменить ни сотруднику, ни ключу API;
//   • сообщение и строки истории о примечании не отдаются сотрудникам с привязкой к объектам;
//   • обычные сообщения — как раньше; откат возвращает всё прежнее, колонку notes не трогает.
// Нужны Docker и psql.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270427_dc_request_notes_to_talk'
const TALK = '20270424_dc_request_talk'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const SUPABASE = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const code = (p) => read(p).replace(/--.*$/gm, '')
const skip = skipReason()

const U = {
  admin: '00000000-0000-4000-8000-0000000dd101',
  editor: '00000000-0000-4000-8000-0000000dd102',   // раздел: правка
  viewer: '00000000-0000-4000-8000-0000000dd103',   // раздел: просмотр, без ФИО
  scoped: '00000000-0000-4000-8000-0000000dd104',   // раздел: правка, только объект OBJ
}
const OBJ = '00000000-0000-4000-8000-0000000dd201'
const OBJ2 = '00000000-0000-4000-8000-0000000dd202'
const id = (n) => `00000000-0000-4000-8000-0000000dd3${String(n).padStart(2, '0')}`
const LONG = id(1)      // примечание в 5000 знаков, две записи истории
const NOLOG = id(2)     // без записи истории
const DELETED = id(3)   // удалённая, объект вне охвата scoped
const BLANK = id(4)     // пустое и пробельное — не переносятся
const SPACES = id(5)
const NONE = id(6)      // без примечания
const CHANGED = id(7)   // после последней записи истории текст менялся мимо неё
const CLEARED = id(8)   // очищено по истории, потом записано без неё
const LONG_TEXT = 'я'.repeat(4999) + '.'
const SPACED = '\n  Первая строка\n\nВторая строка  \t\n'
const CREATED = '2026-03-01T09:00:00.000Z'
const EDITED = '2026-04-05T10:30:00.000Z'

const note = (text) => (text === null ? 'null' : `'${text.replaceAll("'", "''")}'`)
const history = (request, field, at, who, text = 'x') => `insert into public.dc_request_audit_log
  (dc_request_id, event_type, field_name, new_value, description, changed_at, changed_by_name)
  values ('${request}', 'field_updated', '${field}', ${text === null ? 'null' : `to_jsonb(${note(text)}::text)`}, '${field}', '${at}', ${who ? `'${who}'` : 'null'});`

const FIXTURE = `
  insert into public.roles (key, label, is_system) values ('dn_editor', 'Тест: ДС, правка', false), ('dn_viewer', 'Тест: ДС, просмотр', false)
    on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('dn_editor', 'dc_requests', true, true), ('dn_viewer', 'dc_requests', true, false);
  insert into public.objects (id, name, address) values ('${OBJ}', 'Объект один', 'А'), ('${OBJ2}', 'Объект два', 'Б');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, object_ids, created_at) values
    ('${U.admin}', 'admin', true, false, 'Главный Г. Г.', 'a@example.invalid', '{}', '${CREATED}'),
    ('${U.editor}', 'dn_editor', true, false, 'Правкин П. П.', 'e@example.invalid', '{}', '${CREATED}'),
    ('${U.viewer}', 'dn_viewer', true, false, null, 'v@example.invalid', '{}', '${CREATED}'),
    ('${U.scoped}', 'dn_editor', true, false, 'Охватов О. О.', 's@example.invalid', array['${OBJ}']::uuid[], '${CREATED}');
  insert into public.dc_requests (id, object_id, notes, created_at, deleted_at) values
    ('${LONG}', '${OBJ}', '${LONG_TEXT}', '${CREATED}', null),
    ('${NOLOG}', '${OBJ}', 'Заметка без истории', '${CREATED}', null),
    ('${DELETED}', '${OBJ2}', 'Заметка удалённой заявки', '${CREATED}', now()),
    ('${BLANK}', '${OBJ}', E' \\n\\t ', '${CREATED}', null),
    ('${SPACES}', '${OBJ}', ${note(SPACED)}, '${CREATED}', null),
    ('${NONE}', '${OBJ}', null, '${CREATED}', null),
    ('${CHANGED}', '${OBJ}', 'Переписано программой', '${CREATED}', null),
    ('${CLEARED}', '${OBJ}', 'Записано после очистки', '${CREATED}', null);
  ${history(LONG, 'notes', '2026-04-01T08:00:00Z', 'Ранний Р. Р.')}
  ${history(LONG, 'notes', EDITED, 'Поздний П. П.', LONG_TEXT)}
  ${history(LONG, 'works_description', '2026-05-01T08:00:00Z', 'Другой Д. Д.')}
  ${history(DELETED, 'notes', EDITED, 'Удалявший У. У.', 'Заметка удалённой заявки')}
  ${history(SPACES, 'notes', EDITED, 'Пробелов П. П.', SPACED.trim())}
  ${history(BLANK, 'notes', EDITED, 'Стёрший С. С.', null)}
  ${history(CHANGED, 'notes', '2026-04-01T08:00:00Z', 'Ранний Р. Р.', 'Переписано программой')}
  ${history(CHANGED, 'notes', EDITED, 'Поздний П. П.', 'Прежний текст')}
  ${history(CLEARED, 'notes', '2026-04-01T08:00:00Z', 'Ранний Р. Р.', 'Записано до очистки')}
  ${history(CLEARED, 'notes', EDITED, 'Стёрший С. С.', null)}`

// Слепок и миграции до этой. Для базы Яндекса — заготовка закрытой схемы, охват, правило чтения файлов, журнал (как в
// dc-request-talk-db) и правило истории в том виде, в каком его держит база под одной учёткой (load-single-owner.sql).
function prepare(db, yandex) {
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  for (const m of candidateMigrations()) {
    psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
  }
  psqlAt(db.port, null, { file: file('supabase', 'migrations', '20261230_dc_request_notes.sql') })
  if (!yandex) {
    psqlAt(db.port, null, { file: file('supabase', 'migrations', `${TALK}.sql`) })
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-dc-note-'))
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
      INSERT INTO osp_meta.policy_roles VALUES ('public', 's3_documents', 'portal_employee_all', ARRAY['authenticated']),
        ('public', 'dc_request_audit_log', 'Allow all for authenticated users', ARRAY['authenticated']);`)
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
    psqlAt(db.port, `DO $wrap$
      DECLARE q text;
      BEGIN
        SELECT qual INTO q FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dc_request_audit_log' AND policyname = 'Allow all for authenticated users';
        EXECUTE format('ALTER POLICY "Allow all for authenticated users" ON public.dc_request_audit_log USING (CASE WHEN (SELECT osp_private.bypass()) THEN true ELSE ((SELECT osp_private.role_in(''authenticated'')) AND (%s)) END) WITH CHECK (CASE WHEN (SELECT osp_private.bypass()) THEN true ELSE ((SELECT osp_private.role_in(''authenticated'')) AND (%s)) END)', q, q);
      END $wrap$`)
    psqlAt(db.port, 'GRANT EXECUTE ON FUNCTION public.psdc_actor() TO authenticated')
    psqlAt(db.port, `set application_name = 'osp:internal'; begin; ${read(file('migration', 'yandex', `${TALK}.sql`))}; commit;`)
    psqlAt(db.port, 'grant select, insert on public.dc_request_comments, public.dc_request_talk_reads to authenticated; grant all on public.dc_request_comments to service_role')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

describe('Примечания в обсуждение: файлы миграции', () => {
  // Разделы 1–4 (колонка, защита, зеркало, перенос) в обеих базах одни; различаются только права раздела 5.
  const shared = (p) => {
    const text = read(p)
    const from = text.indexOf('-- ── 1. Отметка')
    const to = text.indexOf('-- ── 5. Кому видно')
    assert.ok(from > 0 && to > from, p)
    return text.slice(from, to).trim()
  }
  it('колонка, триггеры и перенос в обеих базах совпадают', () => {
    assert.equal(shared(YANDEX), shared(SUPABASE))
  })

  it('файл Яндекса проходит запреты migrate.sh: без транзакций, psql, CONCURRENTLY и ролей Supabase', () => {
    const sql = code(YANDEX)
    assert.doesNotMatch(sql, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(sql, /^\s*\\/m)
    assert.doesNotMatch(sql, /concurrently/i)
    assert.doesNotMatch(sql, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
  })

  it('проверки обеих баз — один текст и только чтение', () => {
    const body = (p) => code(p).trim()
    const yandex = body(file('migration', 'yandex', `${NAME}.check.sql`))
    assert.equal(yandex, body(file('migration', 'backup', 'checks', '20270427.sql')))
    assert.doesNotMatch(yandex.replace(/'(?:[^']|'')*'/g, "''"), /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/i)
  })
})

for (const stand of [
  { title: 'Supabase', yandex: false, migration: SUPABASE, check: file('migration', 'backup', 'checks', '20270427.sql'),
    talkCheck: file('migration', 'backup', 'checks', '20270424.sql') },
  { title: 'база Яндекса (заготовка)', yandex: true, migration: YANDEX, check: file('migration', 'yandex', `${NAME}.check.sql`),
    talkCheck: file('migration', 'yandex', `${TALK}.check.sql`) },
]) {
  describe(`Примечания в обсуждение: ${stand.title}`, { skip, timeout: 600000 }, () => {
    let db
    let checkBefore = ''
    let before0 = {}
    let requestsBefore = ''
    const sql = (text) => psqlAt(db.port, text)
    const as = (uid, text) => psqlAt(db.port, `begin;
      set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
      set local role authenticated;
      ${text};
      commit;`)
    // Ключ API: шлюз ходит в базу ролью service_role, вошедшего нет.
    const asKey = (text) => psqlAt(db.port, `begin;
      set local "request.jwt.claims" = '{"role":"service_role"}';
      set local role service_role;
      ${text};
      commit;`)
    // Служебная транзакция osp-api без вошедшего (API «только создание»).
    const asService = (text) => psqlAt(db.port, `set application_name = 'osp:internal'; ${text}`)
    const apply = () => (stand.yandex
      ? psqlAt(db.port, `set application_name = 'osp:internal'; begin; ${read(stand.migration)}; commit;`)
      : psqlAt(db.port, null, { file: stand.migration }))
    const rollback = () => psqlAt(db.port, read(ROLLBACK))
    const check = () => psqlAt(db.port, null, { file: stand.check })
    const lines = (out, mark) => out.split('\n').filter((l) => l.startsWith(`${mark} `))
    const schema = () => ({
      policies: sql(`select string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || coalesce(qual, '') || ' / ' || coalesce(with_check, ''), E'\\n' order by tablename, policyname)
        from pg_policies where tablename in ('dc_request_comments', 'dc_request_audit_log')`),
      constraints: sql(`select string_agg(conname || ' ' || pg_get_constraintdef(oid), E'\\n' order by conname) from pg_constraint
        where conrelid = 'public.dc_request_comments'::regclass`),
      triggers: sql(`select string_agg(pg_get_triggerdef(oid), E'\\n' order by tgname) from pg_trigger
        where tgrelid in ('public.dc_request_comments'::regclass, 'public.dc_requests'::regclass) and not tgisinternal`),
      functions: sql(`select string_agg(pg_get_functiondef(p.oid), E'\\n' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname like 'dc\\_request%'`),
      columns: sql(`select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns
        where table_schema = 'public' and table_name = 'dc_request_comments'`),
      indexes: sql(`select string_agg(indexdef, E'\\n' order by indexname) from pg_indexes where tablename = 'dc_request_comments'`),
    })
    const notes = () => sql(`select string_agg(id || '=' || coalesce(md5(notes), '-') || ' ' || coalesce(updated_at::text, '-'), ',' order by id) from public.dc_requests
      where id::text like '%dd3%'`)
    const message = (request) => JSON.parse(sql(`select coalesce(json_agg(json_build_object('id', id, 'author', author_user_id, 'name', author_name,
      'body', body, 'at', floor(extract(epoch from created_at) * 1000)::bigint, 'files', jsonb_array_length(attachments))), '[]')
      from public.dc_request_comments where request_id = '${request}' and is_note`))
    const one = (request) => {
      const rows = message(request)
      assert.equal(rows.length, 1, `одно сообщение «Примечание» у ${request}`)
      return rows[0]
    }
    const setNote = (request, text) => `update public.dc_requests set notes = ${note(text)} where id = '${request}'`
    const fresh = (at) => assert.ok(Math.abs(Date.now() - at) < 120000, 'время — сейчас')
    const newRequest = (object = OBJ, text = null) => sql(`insert into public.dc_requests (object_id, notes) values ('${object}', ${note(text)}) returning id`)
    const insert = (request, extra = {}) => {
      const row = { request_id: `'${request}'`, body: "'Обычное'", ...extra }
      return `insert into public.dc_request_comments (${Object.keys(row).join(', ')}) values (${Object.values(row).join(', ')})`
    }
    const count = (run, where) => Number(run(`select count(*) from public.dc_request_comments where ${where}`))

    before(() => {
      db = startSnapshot()
      prepare(db, stand.yandex)
      sql(FIXTURE)
      requestsBefore = notes()
      before0 = schema()
      checkBefore = check()
      apply()
    })
    after(() => db?.stop())

    it('проверка: до миграции — FAIL, а не ошибка; после — все OK, с числом перенесённых', () => {
      assert.equal(lines(checkBefore, 'FAIL').length, 7, checkBefore)
      const out = check()
      assert.equal(lines(out, 'OK').length, 7, out)
      assert.match(out, /заявок с примечанием 6, сообщений «Примечание» 6, без такого же сообщения 0; по истории автор неизвестен: без записи 1, последняя запись о другом тексте 2$/m)
      assert.doesNotMatch(out, /Заметка|Поздний/, 'без текстов и имён')
      // Комментарий правила сорвал бы загрузку дампа (load.sh переносит комментарии раньше правил).
      assert.equal(sql(`select count(*) from pg_policy p where p.polrelid in ('public.dc_request_comments'::regclass, 'public.dc_request_audit_log'::regclass)
        and obj_description(p.oid, 'pg_policy') is not null`), '0')
      // Проверка обсуждения (20270424) остаётся зелёной.
      assert.doesNotMatch(psqlAt(db.port, null, { file: stand.talkCheck }), /^FAIL/m)
    })

    it('перенос: все непустые целиком, и удалённой заявки; пустые и пробельные — нет; заявки не тронуты', () => {
      assert.equal(sql(`select (select count(*) from public.dc_requests where notes ~ '[^[:space:]]'),
        (select count(*) from public.dc_request_comments where is_note)`), '6|6')
      assert.equal(one(LONG).body, LONG_TEXT)
      assert.equal(one(SPACES).body, SPACED, 'текст как в поле')
      assert.equal(one(DELETED).body, 'Заметка удалённой заявки')
      assert.deepEqual(message(BLANK), [])
      assert.deepEqual(message(NONE), [])
      assert.equal(notes(), requestsBefore)
    })

    it('перенос: автор и время — из последней записи с нынешним текстом, крайние пробелы не мешают; без записи — время создания', () => {
      const long = one(LONG)
      assert.deepEqual([long.author, long.name, long.at, long.files], [null, 'Поздний П. П.', Date.parse(EDITED), 0])
      assert.deepEqual([one(SPACES).name, one(SPACES).at], ['Пробелов П. П.', Date.parse(EDITED)])
      assert.equal(one(DELETED).name, 'Удалявший У. У.')
      assert.deepEqual([one(NOLOG).author, one(NOLOG).name, one(NOLOG).at], [null, null, Date.parse(CREATED)])
    })

    it('перенос: в последней записи другой текст — автора нет, время записи; более ранние не ищутся', () => {
      assert.deepEqual([one(CHANGED).name, one(CHANGED).at, one(CHANGED).body], [null, Date.parse(EDITED), 'Переписано программой'])
    })

    it('перенос: очищенное по истории и записанное потом без неё — без автора', () => {
      assert.deepEqual([one(CLEARED).name, one(CLEARED).at, one(CLEARED).body], [null, Date.parse(EDITED), 'Записано после очистки'])
    })

    it('повторный запуск: без дублей, совпадающее сообщение не меняется', () => {
      sql(history(NOLOG, 'notes', '2026-06-01T08:00:00Z', 'Приписанный П. П.'))
      const all = () => sql(`select string_agg(id || ' ' || coalesce(author_name, '-') || ' ' || created_at || ' ' || md5(body), ',' order by id)
        from public.dc_request_comments`)
      const kept = all()
      apply()
      assert.equal(all(), kept)
      sql(`delete from public.dc_request_audit_log where changed_by_name = 'Приписанный П. П.'`)
      assert.equal(lines(check(), 'OK').length, 7)
    })

    it('прежняя страница пишет примечание после переноса: тот же ряд, автор — вошедший, время — сейчас', () => {
      const was = one(LONG)
      as(U.editor, setNote(LONG, 'Дописано на прежней странице'))
      const now = one(LONG)
      assert.deepEqual([now.id, now.author, now.name, now.body], [was.id, null, 'Правкин П. П.', 'Дописано на прежней странице'])
      fresh(now.at)
      // Без ФИО — почта, как у обычного сообщения.
      as(U.viewer, setNote(LONG, 'От учётки без ФИО'))
      assert.equal(one(LONG).name, 'v@example.invalid')
      // Правка других полей сообщение не трогает.
      const before1 = one(LONG)
      as(U.editor, `update public.dc_requests set works_description = 'Фасад', notes = notes where id = '${LONG}'`)
      assert.deepEqual(one(LONG), before1)
      // Новая заявка с примечанием.
      const r = as(U.editor, `insert into public.dc_requests (object_id, notes) values ('${OBJ}', 'Сразу с примечанием') returning id`)
      assert.deepEqual([one(r).name, one(r).body], ['Правкин П. П.', 'Сразу с примечанием'])
      as(U.editor, `insert into public.dc_requests (object_id, notes) values ('${OBJ}', '   ') returning id`)
      assert.equal(count(sql, `is_note and body ~ '^ *$'`), 0)
    })

    it('ключ API и служебное создание: подпись «API: внешняя программа», в том числе у удалённой заявки', () => {
      asKey(setNote(NOLOG, 'Из внешней программы'))
      assert.deepEqual([one(NOLOG).name, one(NOLOG).body], ['API: внешняя программа', 'Из внешней программы'])
      fresh(one(NOLOG).at)
      const touched = () => sql(`select coalesce(updated_at::text, '-') || ' ' || coalesce(deleted_at::text, '-') from public.dc_requests where id = '${DELETED}'`)
      const was = touched()
      asKey(setNote(DELETED, 'Правка удалённой'))
      assert.equal(one(DELETED).body, 'Правка удалённой')
      assert.equal(touched(), was, 'саму заявку зеркало не меняет')
      const r = id(40)
      asService(`insert into public.dc_requests (id, object_id, notes) values ('${r}', '${OBJ}', 'Создана программой')`)
      assert.deepEqual([one(r).author, one(r).name, one(r).body], [null, 'API: внешняя программа', 'Создана программой'])
      const long = asKey(`insert into public.dc_requests (object_id, notes) values ('${OBJ}', '${LONG_TEXT}') returning id`)
      assert.equal(one(long).body.length, 5000)
      assert.throws(() => asKey(setNote(long, `${LONG_TEXT}!`)), /dc_requests_notes_check/)
    })

    it('очищенное примечание сообщение оставляет, новое — пишется в тот же ряд; проверка не краснеет', () => {
      const r = newRequest(OBJ, 'Было')
      const was = one(r)
      as(U.editor, setNote(r, null))
      assert.deepEqual(one(r), was)
      as(U.editor, setNote(r, ''))
      assert.deepEqual(one(r), was)
      assert.doesNotMatch(check(), /^FAIL/m)
      asKey(setNote(r, 'Стало'))
      assert.deepEqual([one(r).id, one(r).body, one(r).name], [was.id, 'Стало', 'API: внешняя программа'])
    })

    it('сотрудник с привязкой к объектам не получает ни сообщение, ни строки истории о примечании', () => {
      sql(insert(LONG, { body: "'Обычное сообщение'" }))
      const marked = `request_id = '${LONG}' and is_note`
      const ordinary = `request_id = '${LONG}' and not is_note`
      const rows = (run, field) => Number(run(`select count(*) from public.dc_request_audit_log where dc_request_id = '${LONG}' and field_name = '${field}'`))
      assert.equal(count((t) => as(U.scoped, t), marked), 0)
      assert.equal(count((t) => as(U.scoped, t), `request_id = '${LONG}'`), 1)
      assert.equal(count((t) => as(U.scoped, t), ordinary), 1)
      assert.equal(rows((t) => as(U.scoped, t), 'notes'), 0)
      assert.equal(rows((t) => as(U.scoped, t), 'works_description'), 1)
      for (const [who, run] of [['правка', (t) => as(U.editor, t)], ['просмотр', (t) => as(U.viewer, t)], ['администратор', (t) => as(U.admin, t)], ['ключ API', asKey]]) {
        assert.equal(count(run, marked), 1, who)
        assert.equal(rows(run, 'notes'), 2, who)
        assert.equal(rows(run, 'works_description'), 1, who)
      }
      // Запись истории — как раньше: и строка без поля, и строка о поле, и (прямым запросом) строка о примечании.
      as(U.scoped, `insert into public.dc_request_audit_log (dc_request_id, event_type, description) values ('${LONG}', 'restored', 'Проверка')`)
      as(U.scoped, history(LONG, 'folder_path', EDITED, null).replace(/;$/, ''))
      as(U.editor, history(NONE, 'notes', EDITED, null).replace(/;$/, ''))
      assert.equal(Number(sql(`select count(*) from public.dc_request_audit_log where dc_request_id = '${NONE}'`)), 1)
    })

    it('отметку не поставить и сообщение «Примечание» не изменить — ни сотруднику, ни ключу API', () => {
      const r = newRequest()
      sql(insert(r))
      const noted = one(LONG)
      const locked = /ведёт база по полю заявки/
      const forged = { is_note: 'true', body: "'Подделка'", author_name: "'Директор Д. Д.'", created_at: "'2020-01-01T00:00:00Z'" }
      for (const [who, run] of [['сотрудник', (t) => as(U.editor, t)], ['администратор', (t) => as(U.admin, t)], ['ключ API', asKey], ['служебная операция', asService], ['владелец', sql]]) {
        assert.throws(() => run(insert(r, forged)), locked, `${who}: вставка`)
        // Настройка зеркала, выставленная снаружи, не помогает: запись не из триггера.
        assert.throws(() => run(`set local osp.dc_note_mirror = '${r}'; ${insert(r, forged)}`), locked, `${who}: настройка`)
      }
      for (const [who, run] of [['ключ API', asKey], ['служебная операция', asService]]) {
        for (const set of ["body = 'x'", "author_name = 'x'", "created_at = now()", 'is_note = false', `request_id = '${r}'`]) {
          assert.throws(() => run(`update public.dc_request_comments set ${set} where id = '${noted.id}'`), locked, `${who}: ${set}`)
        }
        assert.throws(() => run(`update public.dc_request_comments set is_note = true where request_id = '${r}' and not is_note`), locked, `${who}: отметка на обычном`)
        assert.throws(() => run(`delete from public.dc_request_comments where id = '${noted.id}'`), locked, `${who}: удаление`)
        assert.throws(() => run(`set local osp.dc_note_mirror = '${LONG}'; update public.dc_request_comments set author_name = 'x' where id = '${noted.id}'`),
          locked, `${who}: настройка снаружи`)
      }
      // Сотруднику правка и удаление сообщений не выданы и так: отказ в правах или ни одной строки.
      for (const text of [`update public.dc_request_comments set body = 'x' where id = '${noted.id}'`, `delete from public.dc_request_comments where id = '${noted.id}'`]) {
        for (const uid of [U.editor, U.admin]) {
          try {
            assert.equal(as(uid, `set local osp.dc_note_mirror = '${LONG}'; with x as (${text} returning 1) select count(*) from x`), '0')
          } catch (e) { assert.match(e.message, /permission denied|ведёт база/) }
        }
      }
      assert.deepEqual(one(LONG), noted)
      assert.equal(count(sql, `request_id = '${r}'`), 1)
    })

    it('отметку не принимает и запись из чужого триггера: без настройки зеркала и с настройкой другой заявки', () => {
      const r = newRequest()
      sql(`create table public.note_forger (request uuid);
        create function public.note_forger_write() returns trigger language plpgsql as $f$
        begin
          insert into public.dc_request_comments (request_id, body, author_name, is_note) values (new.request, 'Подделка', 'Директор Д. Д.', true);
          return null;
        end $f$;
        create trigger note_forger_write after insert on public.note_forger for each row execute function public.note_forger_write();`)
      try {
        // Возвращает подсказку отказа: по ней видно, что отказала именно защита отметки.
        const forge = (setting) => sql(`begin; ${setting}
          do $t$ declare h text; begin
            insert into public.note_forger values ('${r}');
          exception when others then
            get stacked diagnostics h = pg_exception_hint;
            raise exception 'отказ: %', h;
          end $t$; commit;`)
        assert.throws(() => forge(''), /отказ: dc_request_note_locked/, 'без настройки')
        assert.throws(() => forge(`set local osp.dc_note_mirror = '${LONG}';`), /отказ: dc_request_note_locked/, 'настройка другой заявки')
        assert.equal(count(sql, `request_id = '${r}'`), 0)
      } finally {
        sql('drop table public.note_forger; drop function public.note_forger_write()')
      }
    })

    it('обычные сообщения — как раньше: 4000 знаков, автор и время от базы, удалённая заявка — только чтение', () => {
      const r = newRequest()
      assert.throws(() => as(U.editor, insert(r, { body: `'${'я'.repeat(4001)}'` })), /dc_request_comments_body_check/)
      assert.throws(() => asKey(insert(r, { body: `'${'я'.repeat(4001)}'` })), /dc_request_comments_body_check/)
      as(U.editor, insert(r, { body: `'${'я'.repeat(4000)}'`, author_name: "'Подделка'", created_at: "'2020-01-01T00:00:00Z'" }))
      assert.equal(sql(`select author_name || '|' || (created_at > now() - interval '1 hour') || '|' || is_note from public.dc_request_comments where request_id = '${r}'`),
        'Правкин П. П.|true|false')
      asKey(insert(r, { author_name: "'Обмен'" }))
      assert.equal(count(sql, `request_id = '${r}' and author_name = 'API: Обмен'`), 1)
      assert.throws(() => as(U.editor, insert(DELETED)), /row-level security|только для чтения/)
      assert.throws(() => asKey(insert(DELETED)), /только для чтения/)
    })

    it('удаление насовсем: примечание перепиской не считается и уходит вместе с заявкой', () => {
      const noted = newRequest(OBJ, 'Только примечание')
      as(U.editor, `delete from public.dc_requests where id = '${noted}'`)
      assert.equal(count(sql, `request_id = '${noted}'`), 0)
      const talked = newRequest(OBJ, 'И переписка')
      sql(insert(talked))
      assert.throws(() => as(U.editor, `delete from public.dc_requests where id = '${talked}'`), /удаляет насовсем только администратор/)
      assert.equal(count(sql, `request_id = '${talked}'`), 2)
      as(U.admin, `delete from public.dc_requests where id = '${talked}'`)
      assert.equal(count(sql, `request_id = '${talked}'`), 0)
      const byKey = newRequest(OBJ, 'Удалит программа')
      asKey(`delete from public.dc_requests where id = '${byKey}'`)
      assert.equal(count(sql, `request_id = '${byKey}'`), 0)
    })

    it('откат убирает сообщения «Примечание» и возвращает прежнее; notes не меняется; повторное применение переносит заново', () => {
      // Выгрузка из шапки отката: очищенное после миграции примечание есть только в сообщении.
      as(U.editor, setNote(NOLOG, null))
      const header = read(ROLLBACK)
      const query = header.slice(header.indexOf('--   select '), header.indexOf(';', header.indexOf('--   select '))).replace(/^--/gm, '')
      assert.deepEqual(sql(query).split('\n').map((l) => l.split('|')[0]), [NOLOG])
      const ordinary = () => sql('select count(*), coalesce(sum(char_length(body)), 0) from public.dc_request_comments where not is_note')
      const kept = ordinary()
      const requests = notes()
      rollback()
      rollback()
      assert.deepEqual(schema(), before0)
      assert.equal(sql(`select to_regclass('osp_private.policy_backup_20270427')`), '')
      assert.equal(notes(), requests)
      assert.equal(sql('select count(*), coalesce(sum(char_length(body)), 0) from public.dc_request_comments'), kept)
      assert.ok(lines(check(), 'FAIL').length >= 6, check())
      assert.doesNotMatch(psqlAt(db.port, null, { file: stand.talkCheck }), /^FAIL/m)
      as(U.editor, setNote(NONE, 'Записано без миграции'))
      as(U.editor, insert(NONE))
      assert.equal(count(sql, `request_id = '${NONE}'`), 1)
      assert.equal(Number(as(U.scoped, `select count(*) from public.dc_request_audit_log where dc_request_id = '${LONG}' and field_name = 'notes'`)), 2)
      apply()
      const out = check()
      assert.equal(lines(out, 'OK').length, 7, out)
      assert.equal(one(NONE).body, 'Записано без миграции')
      assert.equal(one(LONG).body, 'От учётки без ФИО')
      assert.equal(Number(as(U.scoped, `select count(*) from public.dc_request_audit_log where dc_request_id = '${LONG}' and field_name = 'notes'`)), 0)
      assert.equal(count((t) => as(U.scoped, t), 'is_note'), 0)
    })
  })
}
