// «Заявки на ДС»: обсуждение в окне заявки (миграция 20270424_dc_request_talk, решения владельца 29.12.2026) на слепке схемы прода.
// Люди и заявки вымышленные. Одни и те же проверки — на двух стендах:
//   • «Supabase» — supabase/migrations/20270424…;
//   • «база Яндекса» — тот же слепок с заготовкой закрытой схемы (как tests/db/lib/focus-stand.mjs) и migration/yandex/20270424….
//     Это не копия прода: роли и загрузка настоящими инструментами переноса — tests/db/yandex-migrations.test.mjs (нужна копия).
// Что держит база:
//   • читает и пишет, кто видит раздел; с привязкой к объектам — по заявкам своих объектов, включая файлы;
//   • автор, время и снимок файлов — от базы; без вошедшего (ключ API) подпись всегда с приставкой «API: »;
//   • отправленный файл не меняет и не удаляет никто, и без вошедшего; свой неотправленный автор убирает;
//   • прочие файлы заявок на ДС и файлы ДП/ДС под новые триггеры не попадают;
//   • «прочитано» — у каждого своё; граница первого входа — создание учётки.
// Нужны Docker и psql. Страница — dc-request-talk.test.mjs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270424_dc_request_talk'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const SUPABASE = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const code = (p) => read(p).replace(/--.*$/gm, '')
const skip = skipReason()

const U = {
  admin: '00000000-0000-4000-8000-0000000dc101',
  editor: '00000000-0000-4000-8000-0000000dc102',   // раздел: правка
  viewer: '00000000-0000-4000-8000-0000000dc103',   // раздел: просмотр
  viewer2: '00000000-0000-4000-8000-0000000dc104',  // раздел: просмотр
  scoped: '00000000-0000-4000-8000-0000000dc105',   // раздел: просмотр, только объект OBJ
  none: '00000000-0000-4000-8000-0000000dc106',     // сотрудник без раздела
}
const OBJ = '00000000-0000-4000-8000-0000000dc201'
const OBJ2 = '00000000-0000-4000-8000-0000000dc202'
const R1 = '00000000-0000-4000-8000-0000000dc301'
const R2 = '00000000-0000-4000-8000-0000000dc302'
const R3 = '00000000-0000-4000-8000-0000000dc303'   // объект OBJ2 — вне охвата scoped
const CHECK_REQ = '00000000-0000-4000-8000-0000000dc401' // заявка на проверку ДП/ДС
const CREATED = '2026-03-01T09:00:00.000Z'

const FIXTURE = `
  insert into public.roles (key, label, is_system) values ('dc_editor', 'Тест: ДС, правка', false), ('dc_viewer', 'Тест: ДС, просмотр', false),
    ('dc_none', 'Тест: без раздела', false) on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('dc_editor', 'dc_requests', true, true), ('dc_viewer', 'dc_requests', true, false), ('dc_editor', 'doc_check_requests', true, true);
  insert into public.objects (id, name, address) values ('${OBJ}', 'Объект один', 'А'), ('${OBJ2}', 'Объект два', 'Б');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, object_ids, created_at) values
    ('${U.admin}', 'admin', true, false, 'Главный Г. Г.', 'a@example.invalid', '{}', '${CREATED}'),
    ('${U.editor}', 'dc_editor', true, false, 'Правкин П. П.', 'e@example.invalid', '{}', '${CREATED}'),
    ('${U.viewer}', 'dc_viewer', true, false, 'Смотров С. С.', 'v@example.invalid', '{}', '${CREATED}'),
    ('${U.viewer2}', 'dc_viewer', true, false, null, 'v2@example.invalid', '{}', null),
    ('${U.scoped}', 'dc_viewer', true, false, 'Охватов О. О.', 's@example.invalid', array['${OBJ}']::uuid[], '${CREATED}'),
    ('${U.none}', 'dc_none', true, false, 'Безразделов Б. Б.', 'n@example.invalid', '{}', '${CREATED}');
  insert into public.dc_requests (id, object_id) values ('${R1}', '${OBJ}'), ('${R2}', '${OBJ}'), ('${R3}', '${OBJ2}');
  insert into public.doc_check_requests (id, doc_type, object_id, status) values ('${CHECK_REQ}', 'ds', '${OBJ}', 'in_progress');`

// Слепок и миграции до обсуждения. Для базы Яндекса — заготовка закрытой схемы, охват и правило чтения файлов (20270120), журнал
// (20270121) и ветка ref_exchange (20270316) — в том виде, в каком правило стоит на проде.
function prepare(db, yandex) {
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

describe('Обсуждение заявок на ДС: файлы миграции', () => {
  // Одни тела функций и триггеров: различаются охват (у каждой базы свой источник) и права.
  const shared = (p) => {
    const text = read(p)
    const from = text.indexOf('-- Заявка в охвате вошедшего')
    const to = text.search(/\n-- ── (Права ─|5\. Строки файлов)/)
    assert.ok(from > 0 && to > from, p)
    return text.slice(from, to).trim()
  }
  it('тела функций, таблицы и триггеры в обеих базах совпадают', () => {
    assert.equal(shared(YANDEX), shared(SUPABASE))
  })

  it('файл Яндекса проходит запреты migrate.sh: без транзакций, psql, CONCURRENTLY и ролей Supabase', () => {
    const sql = code(YANDEX)
    assert.doesNotMatch(sql, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(sql, /^\s*\\/m)
    assert.doesNotMatch(sql, /concurrently/i)
    assert.doesNotMatch(sql, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
  })
})

for (const stand of [
  { title: 'Supabase', yandex: false, migration: SUPABASE, check: file('migration', 'backup', 'checks', '20270424.sql') },
  { title: 'база Яндекса (заготовка)', yandex: true, migration: YANDEX, check: file('migration', 'yandex', `${NAME}.check.sql`) },
]) {
  describe(`Обсуждение заявок на ДС: ${stand.title}`, { skip, timeout: 600000 }, () => {
    let db
    let checkBefore = ''
    let policyBefore = ''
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
    // Поставить миграцию, как её ставит свой инструмент: у Яндекса — одной транзакцией со служебной отметкой.
    const apply = () => {
      if (!stand.yandex) return psqlAt(db.port, null, { file: stand.migration })
      psqlAt(db.port, `set application_name = 'osp:internal'; begin; ${read(stand.migration)}; commit;`)
      // Одна учётка базы Яндекса — владелец таблиц; на стенде её роль играет authenticated, поэтому выдача — здесь.
      return psqlAt(db.port, 'grant select, insert on public.dc_request_comments, public.dc_request_talk_reads to authenticated; grant all on public.dc_request_comments to service_role')
    }
    const check = () => psqlAt(db.port, null, { file: stand.check })
    const policy = () => sql(`select qual from pg_policies where schemaname = 'public' and tablename = 's3_documents' and policyname = 'portal_employee_all'`)

    let fileN = 0
    const insertFile = (request, { category = 'dc_request_chat', name = 'Скан.pdf', uploadedBy = null, owner = 'dc_request', folder = 'dc-requests' } = {}) => {
      fileN += 1
      return `insert into public.s3_documents (owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, doc_category, uploaded_by, sha256)
        values ('${owner}', '${request}', '${folder}/${request}/f${fileN}-x.pdf', '${name}', 'application/pdf', ${1000 + fileN},
                '${category}', ${uploadedBy ? `'${uploadedBy}'` : 'null'}, '${String(fileN).padStart(64, 'a')}') returning id`
    }
    const addFile = (uid, request, opts = {}) => as(uid, insertFile(request, { uploadedBy: uid, ...opts }))
    const insertPost = (request, body, attachments = [], extra = '') => `insert into public.dc_request_comments (request_id, body, attachments${extra ? ', author_name, author_user_id' : ''})
      values ('${request}', '${body}', '${JSON.stringify(attachments)}'::jsonb${extra}) returning attachments`
    const post = (uid, request, body, attachments) => JSON.parse(as(uid, insertPost(request, body, attachments)))
    const lastComment = (request) => JSON.parse(sql(`select json_build_object('author', author_user_id, 'name', author_name, 'body', body, 'files', jsonb_array_length(attachments))
      from public.dc_request_comments where request_id = '${request}' order by created_at desc limit 1`))

    before(() => {
      db = startSnapshot()
      prepare(db, stand.yandex)
      checkBefore = check()
      policyBefore = policy()
      apply()
      sql(FIXTURE)
    })
    after(() => db?.stop())

    it('проверка до миграции — FAIL, а не ошибка; после — все OK; миграция повторяется', () => {
      const lines = (out, mark) => out.split('\n').filter((l) => l.startsWith(`${mark} `)).length
      assert.equal(lines(checkBefore, 'FAIL'), 6, checkBefore)
      apply()
      const out = check()
      assert.equal(lines(out, 'OK'), 6, out)
      assert.doesNotMatch(out, /^FAIL/m, out)
    })

    it('читает и пишет, кто видит раздел; автор и время — от базы', () => {
      as(U.viewer, insertPost(R1, '  Проверьте сумму  ', [], `, 'Подделка', '${U.editor}'`))
      assert.deepEqual(lastComment(R1), { author: U.viewer, name: 'Смотров С. С.', body: 'Проверьте сумму', files: 0 })
      as(U.viewer2, insertPost(R1, 'Без ФИО'))
      assert.equal(lastComment(R1).name, 'v2@example.invalid')
      assert.equal(as(U.editor, `select count(*) from public.dc_request_comments where request_id = '${R1}'`), '2')
      assert.throws(() => as(U.none, insertPost(R1, 'Мимо')), /row-level security/)
      assert.equal(as(U.none, `select count(*) from public.dc_request_comments`), '0')
      assert.throws(() => as(U.viewer, insertPost(R1, '   ')), /dc_request_comments_body_check/)
      assert.throws(() => as(U.viewer, insertPost(R1, 'я'.repeat(4001))), /dc_request_comments_body_check/)
      const touch = (text) => {
        try { return as(U.editor, `with x as (${text} returning 1) select count(*) from x`) } catch (e) { return /permission denied/.test(e.message) ? '0' : e.message }
      }
      assert.equal(touch(`update public.dc_request_comments set body = 'x'`), '0', 'сообщение не правится')
      assert.equal(touch('delete from public.dc_request_comments'), '0', 'и не удаляется')
    })

    it('привязка к объектам: своя заявка — да, чужая — ни сообщений, ни записи, ни файлов, ни отметки', () => {
      const f = addFile(U.viewer, R3, { name: 'Чужой объект.pdf' })
      post(U.viewer, R3, 'По второму объекту', [f])
      const doc = addFile(U.editor, R3, { category: 'general' })
      post(U.scoped, R1, 'По своему объекту', [addFile(U.scoped, R1)])
      assert.equal(as(U.scoped, `select count(*) from public.dc_request_comments where request_id = '${R3}'`), '0')
      assert.notEqual(as(U.scoped, `select count(*) from public.dc_request_comments where request_id = '${R1}'`), '0')
      assert.throws(() => as(U.scoped, insertPost(R3, 'Мимо')), /row-level security/)
      assert.throws(() => addFile(U.scoped, R3), /прикладывает сотрудник, который видит заявку/)
      assert.equal(as(U.scoped, `select public.dc_request_talk_mark('${R3}', 1000)`), '')
      assert.equal(as(U.scoped, `select public.dc_request_talk_mark('${R1}', 1000)`), '1000')
      // Строки файлов: на базе Яндекса файл обсуждения виден в охвате, прочие файлы заявок — как раньше, всему разделу.
      const sees = (uid, id) => as(uid, `select count(*) from public.s3_documents where id = '${id}'`)
      assert.equal(sees(U.scoped, f), stand.yandex ? '0' : '1')
      assert.equal(sees(U.scoped, doc), '1')
      assert.equal(sees(U.viewer, f), '1')
      assert.equal(sees(U.admin, f), '1')
      if (stand.yandex) assert.equal(sees(U.none, f), '0')
    })

    it('снимок файла собирает база; в истории — при отправке, с автором', () => {
      const f = addFile(U.viewer, R2, { name: 'Замечания.pdf', uploadedBy: U.editor })
      assert.equal(sql(`select uploaded_by from public.s3_documents where id = '${f}'`), U.viewer)
      const log = () => JSON.parse(sql(`select coalesce(json_agg(json_build_object('event', event_type, 'text', description, 'who', changed_by_name, 'role', changed_by_role,
        'value', new_value - 'comment_id') order by changed_at, description), '[]') from public.dc_request_audit_log where dc_request_id = '${R2}'`))
      assert.deepEqual(log(), [], 'неотправленный файл историю не засоряет')
      const saved = post(U.viewer, R2, '', [{ id: f, file_name: 'Подделка.pdf', s3_key: 'dc-requests/x/чужой.pdf', size_bytes: 1 }])
      assert.deepEqual(saved, [{ id: f, file_name: 'Замечания.pdf', mime_type: 'application/pdf', size_bytes: 1000 + fileN,
        sha256: String(fileN).padStart(64, 'a'), s3_key: `dc-requests/${R2}/f${fileN}-x.pdf` }])
      assert.deepEqual(log(), [{ event: 'file_attached', text: 'В обсуждении, файлов: 1', who: 'Смотров С. С.', role: 'dc_viewer',
        value: { category: 'dc_request_chat', count: 1 } }], 'без имён файлов: историю читает весь раздел, без охвата по объектам')
    })

    it('к сообщению — только свой файл обсуждения этой заявки и один раз', () => {
      const own = addFile(U.viewer, R1)
      post(U.viewer, R1, 'Первый раз', [own])
      assert.throws(() => post(U.viewer, R1, 'Второй раз', [own]), /уже отправлен/)
      const twice = addFile(U.viewer, R1)
      assert.throws(() => post(U.viewer, R1, 'Дважды в одном', [twice, twice]), /уже отправлен/)
      assert.throws(() => post(U.viewer, R1, 'Чужой', [addFile(U.viewer2, R1)]), /только свой файл этой заявки/)
      assert.throws(() => post(U.viewer, R1, 'Другой заявки', [addFile(U.viewer, R2)]), /только свой файл этой заявки/)
      assert.throws(() => post(U.editor, R1, 'Документ заявки', [addFile(U.editor, R1, { category: 'general' })]), /только свой файл этой заявки/)
      assert.throws(() => post(U.viewer, R1, 'Нет файла', ['00000000-0000-4000-8000-000000000000']), /не найден/)
      assert.throws(() => post(U.viewer, R1, 'Не id', ['../../etc']), /не найден/)
      assert.throws(() => post(U.viewer, R1, 'Много', Array.from({ length: 21 }, () => addFile(U.viewer, R1))), /attachments_check/)
    })

    it('отправленный файл не меняет и не удаляет никто; черновик убирает только автор', () => {
      const f = addFile(U.viewer, R1, { name: 'Протокол.pdf' })
      post(U.viewer, R1, 'Протокол', [f])
      for (const [who, run] of [['автор', (t) => as(U.viewer, t)], ['правка', (t) => as(U.editor, t)], ['администратор', (t) => as(U.admin, t)], ['ключ API', asKey]]) {
        assert.throws(() => run(`delete from public.s3_documents where id = '${f}'`), /удалить нельзя/, who)
        for (const set of ["file_name = 'Другой.pdf'", "notes = 'x'", "s3_key = 'dc-requests/x/y.pdf'", `owner_id = '${R2}'`, "doc_category = 'general'"]) {
          assert.throws(() => run(`update public.s3_documents set ${set} where id = '${f}'`), /изменить нельзя/, `${who}: ${set}`)
        }
      }
      const doc = addFile(U.editor, R1, { category: 'general' })
      assert.throws(() => as(U.editor, `update public.s3_documents set doc_category = 'dc_request_chat' where id = '${doc}'`), /перенести в обсуждение/)
      assert.throws(() => asKey(`update public.s3_documents set doc_category = 'dc_request_chat' where id = '${doc}'`), /перенести в обсуждение/)

      const draft = addFile(U.viewer, R1)
      for (const run of [(t) => as(U.viewer2, t), (t) => as(U.editor, t), (t) => as(U.admin, t), asKey]) {
        assert.throws(() => run(`delete from public.s3_documents where id = '${draft}'`), /удалить нельзя/)
      }
      assert.equal(as(U.viewer, `delete from public.s3_documents where id = '${draft}' returning id`), draft)
    })

    it('автора лишили охвата: отправленный им файл по-прежнему не удалить', () => {
      const f = addFile(U.scoped, R1)
      post(U.scoped, R1, 'Пока вижу', [f])
      sql(`update public.user_roles set object_ids = array['${OBJ2}']::uuid[] where user_id = '${U.scoped}'`)
      try {
        // Строка файла вне охвата не видна (база Яндекса) или удаление отбивает триггер (Supabase) — файл остаётся.
        if (stand.yandex) assert.equal(as(U.scoped, `delete from public.s3_documents where id = '${f}' returning id`), '')
        else assert.throws(() => as(U.scoped, `delete from public.s3_documents where id = '${f}'`), /удалить нельзя/)
        assert.equal(sql(`select count(*) from public.s3_documents where id = '${f}'`), '1')
      } finally {
        sql(`update public.user_roles set object_ids = array['${OBJ}']::uuid[] where user_id = '${U.scoped}'`)
      }
    })

    it('отправка и удаление одного черновика разом: файл либо в сообщении и на месте, либо убран и не отправлен', async () => {
      const f = addFile(U.viewer, R1, { name: 'Гонка.pdf' })
      const claims = JSON.stringify({ sub: U.viewer, role: 'authenticated' })
      const psql = (text) => new Promise((resolve) => {
        const p = spawn('psql', ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text])
        let err = ''
        p.stderr.on('data', (d) => { err += d })
        p.on('close', (status) => resolve({ status, err }))
      })
      const head = `begin; set local "request.jwt.claims" = '${claims}'; set local role authenticated;`
      const send = psql(`${head} ${insertPost(R1, 'Гонка', [f])}; select pg_sleep(1.5); commit;`)
      await new Promise((r) => { setTimeout(r, 600) })
      const remove = await psql(`${head} delete from public.s3_documents where id = '${f}'; commit;`)
      assert.equal((await send).status, 0)
      assert.notEqual(remove.status, 0)
      assert.match(remove.err, /удалить нельзя/)
      assert.equal(sql(`select count(*) from public.s3_documents where id = '${f}'`), '1')
    })

    it('ключ API: подпись с приставкой, свои файлы; чужой черновик не приложить; отметок нет', () => {
      asKey(insertPost(R2, 'Из программы', [], ", 'Смотров С. С.', null"))
      assert.deepEqual(lastComment(R2), { author: null, name: 'API: Смотров С. С.', body: 'Из программы', files: 0 })
      asKey(insertPost(R2, 'Повторная приставка', [], `, ' api:  Обмен   1С ', '${U.editor}'`))
      assert.deepEqual(lastComment(R2), { author: null, name: 'API: Обмен 1С', body: 'Повторная приставка', files: 0 })
      asKey(insertPost(R2, 'Без имени'))
      assert.equal(lastComment(R2).name, 'API: внешняя программа')

      const f = asKey(insertFile(R2, { name: 'Выгрузка.xlsx' }))
      assert.throws(() => post(U.editor, R2, 'Чужой', [f]), /только свой файл этой заявки/)
      assert.throws(() => asKey(insertPost(R2, 'Чужой', [addFile(U.viewer, R2)])), /только свой файл этой заявки/)
      asKey(insertPost(R2, 'С файлом', [f]))
      assert.equal(sql(`select changed_by_name || '|' || coalesce(changed_by_role, 'нет') from public.dc_request_audit_log
        where dc_request_id = '${R2}' order by changed_at desc limit 1`), 'API: внешняя программа|api')
      const draft = asKey(insertFile(R2))
      assert.throws(() => as(U.editor, `delete from public.s3_documents where id = '${draft}'`), /удалить нельзя/)
      assert.equal(asKey(`delete from public.s3_documents where id = '${draft}' returning id`), draft)
      assert.throws(() => asKey('select public.dc_request_talk_state(null, null)'), /Нет доступа/)
      assert.throws(() => asKey(`select public.dc_request_talk_mark('${R2}', 1)`), /Нет доступа/)
    })

    it('«прочитано»: у каждого своё; граница первого входа — создание учётки; отметки растут и не позже «сейчас»', () => {
      const state = (uid, since = 'null', seen = 'null') => JSON.parse(as(uid, `select public.dc_request_talk_state(${since}, ${seen})`))
      const first = state(U.viewer)
      assert.equal(first.since, Date.parse(CREATED), 'сообщения, написанные до первого захода, — новые')
      assert.deepEqual(first.seen, {})
      assert.deepEqual(state(U.viewer, 5, `'{"${R1}": 1}'::jsonb`), first, 'второй вызов ничего не меняет')
      assert.equal(state(U.viewer2).since, 0, 'дата учётки неизвестна — всё новое')
      const given = state(U.editor, 1000, `'${JSON.stringify({ [R1]: 5000, [R2]: Date.now() + 10 ** 9, 'не-заявка': 1, [R3]: 'x' })}'::jsonb`)
      assert.equal(given.since, 1000)
      assert.deepEqual(Object.keys(given.seen).sort(), [R1, R2].sort())
      assert.ok(given.seen[R2] <= Date.now() + 1000)

      const mark = (uid, request, at) => as(uid, `select public.dc_request_talk_mark('${request}', ${at})`)
      assert.equal(mark(U.viewer, R1, 7000), '7000')
      assert.equal(mark(U.viewer, R1, 6000), '7000', 'назад не идёт')
      assert.ok(Number(mark(U.viewer, R1, Date.now() + 10 ** 9)) <= Date.now() + 1000)
      assert.equal(state(U.viewer2).seen[R1], undefined, 'чужая отметка не видна')
      // Отметка раньше первого чтения состояния не сдвигает границу на «сейчас».
      assert.equal(mark(U.admin, R1, 5), '5')
      assert.equal(state(U.admin).since, Date.parse(CREATED))
      assert.throws(() => as(U.none, 'select public.dc_request_talk_state(null, null)'), /Нет доступа/)
      assert.throws(() => as(U.none, `select public.dc_request_talk_mark('${R1}', 1)`), /Нет доступа/)
      if (stand.yandex) assert.equal(as(U.viewer, 'select count(*) from public.dc_request_talk_reads'), '0')
      else assert.throws(() => as(U.viewer, 'select count(*) from public.dc_request_talk_reads'), /permission denied/)
    })

    it('удалённая заявка — только чтение; удалили насовсем — переписка ушла, файлы убирает администратор', () => {
      const r = sql(`insert into public.dc_requests (object_id) values ('${OBJ}') returning id`)
      const sent = addFile(U.viewer, r)
      const draft = addFile(U.viewer, r)
      post(U.viewer, r, 'Файл', [sent])
      sql(`update public.dc_requests set deleted_at = now() where id = '${r}'`)
      assert.throws(() => addFile(U.viewer, r), /прикладывает сотрудник, который видит заявку/)
      assert.throws(() => post(U.viewer, r, 'Поздно', [draft]), /обсуждение только для чтения/)
      assert.throws(() => asKey(insertPost(r, 'Поздно')), /обсуждение только для чтения/)
      assert.throws(() => as(U.admin, `delete from public.s3_documents where id = '${sent}'`), /удалить нельзя/, 'пока заявка есть — и администратору')
      const byEditor = () => as(U.editor, `delete from public.dc_requests where id = '${r}'`)
      assert.throws(byEditor, /удаляет насовсем только администратор/, 'сотрудник прямым запросом переписку не сотрёт')
      as(U.admin, `delete from public.dc_requests where id = '${r}'`)
      assert.equal(sql(`select count(*) from public.dc_request_comments where request_id = '${r}'`), '0')
      assert.throws(() => as(U.editor, `delete from public.s3_documents where id = '${sent}'`), /удалить нельзя/)
      assert.throws(() => as(U.viewer, `delete from public.s3_documents where id = '${sent}'`), /удалить нельзя/, 'и автору')
      as(U.admin, `delete from public.s3_documents where owner_id = '${r}'`)
      assert.equal(sql(`select count(*) from public.s3_documents where owner_id = '${r}'`), '0')
    })

    it('прочие файлы заявок на ДС и файлы ДП/ДС новые триггеры не задевают', () => {
      const doc = addFile(U.editor, R1, { category: 'general', name: 'Смета.pdf' })
      as(U.editor, `update public.s3_documents set file_name = 'Смета 2.pdf', notes = 'Описание' where id = '${doc}'`)
      assert.equal(as(U.editor, `delete from public.s3_documents where id = '${doc}' returning file_name`), 'Смета 2.pdf')
      const chat = addFile(U.editor, CHECK_REQ, { owner: 'doc_check_request', folder: 'doc-check-requests', category: 'doc_check_chat' })
      as(U.editor, `insert into public.doc_check_request_comments (request_id, body, attachments) values ('${CHECK_REQ}', 'ДП/ДС', '["${chat}"]')`)
      assert.throws(() => as(U.editor, `delete from public.s3_documents where id = '${chat}'`), /удалить нельзя/)
      assert.equal(sql(`select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = 'public.s3_documents'::regclass and tgname like '%dc_chat%'`),
        's3_documents_dc_chat_attach,s3_documents_dc_chat_change,s3_documents_dc_chat_detach')
    })

    it('откат закрывает обсуждение, данные остаются; повторное применение возвращает всё', () => {
      const count = () => sql('select (select count(*) from public.dc_request_comments), (select count(*) from public.dc_request_talk_reads)')
      const kept = count()
      const rollback = () => psqlAt(db.port, `set application_name = 'osp:internal'; ${read(ROLLBACK)}`)
      rollback()
      rollback()
      assert.equal(count(), kept)
      assert.match(check(), /^FAIL /m)
      assert.throws(() => as(U.viewer, insertPost(R1, 'После отката')), /закрыто|row-level security/)
      assert.throws(() => asKey(insertPost(R1, 'После отката', [], `, 'Правкин П. П.', '${U.editor}'`)), /Обсуждение заявок на ДС закрыто/, 'и ключу API — от чужого имени')
      if (stand.yandex) assert.match(policy(), /dc_request_chat/, 'файлы обсуждения остались — правило не возвращено')
      apply()
      assert.doesNotMatch(check(), /^FAIL/m)
      const f = addFile(U.viewer, R1)
      post(U.viewer, R1, 'Снова пишем', [f])
      assert.throws(() => as(U.editor, `delete from public.s3_documents where id = '${f}'`), /удалить нельзя/)
      if (!stand.yandex) return
      // Файлов обсуждения нет — откат возвращает правило чтения файлов слово в слово.
      sql(`alter table public.s3_documents disable trigger s3_documents_dc_chat_detach;
        delete from public.s3_documents where doc_category = 'dc_request_chat';
        alter table public.s3_documents enable trigger s3_documents_dc_chat_detach`)
      rollback()
      assert.equal(policy(), policyBefore)
    })
  })
}
