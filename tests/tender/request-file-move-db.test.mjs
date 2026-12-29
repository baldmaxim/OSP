// Файлы заявок ДП/ДС и заявок на ДС: перенос в «Из обсуждения» и обратно (миграция 20270428_request_file_move_chat, решение владельца
// 29.12.2026) на слепке схемы прода. Люди и заявки вымышленные. Одни и те же проверки — для Supabase и для заготовки базы Яндекса
// (tests/db/lib/dc-talk-stand.mjs; там прямую правку категории вошедшим запрещает s3_documents_user_guard, и перенос идёт со служебной
// отметкой, как в действии move сервера).
// Что держит база:
//   • отправленный в переписке файл переносится в любой раздел и обратно — меняется только категория, в сообщении он остаётся;
//   • удалить, перенаправить или отдать другому владельцу отправленный файл нельзя, в каком бы разделе он ни стоял;
//   • файл раздела в «Из обсуждения» — своей категорией «…_moved»: он обычный, его удаляют; категория обсуждения ему закрыта, а
//     неотправленный черновик в раздел не переносится;
//   • право — правка раздела; у заявок на ДС — ещё охват по объектам; у ДП/ДС — ещё автор своей заявки в «Новых».
// Нужны Docker и psql. Сервер — tests/osp-api/doc-check-file-move.test.mjs, страница — doc-check-file-move и dc-request-window-docs.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt } from '../db/lib/stand.mjs'
import { prepareTalkStand } from '../db/lib/dc-talk-stand.mjs'

const NAME = '20270428_request_file_move_chat'
const TALK = '20270424_dc_request_talk'
const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const SUPABASE = (name) => file('supabase', 'migrations', `${name}.sql`)
const YANDEX = (name) => file('migration', 'yandex', `${name}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const skip = skipReason()

const U = {
  admin: '00000000-0000-4000-8000-0000000fe101',
  editor: '00000000-0000-4000-8000-0000000fe102', // оба раздела: правка
  viewer: '00000000-0000-4000-8000-0000000fe103', // оба раздела: просмотр
  scoped: '00000000-0000-4000-8000-0000000fe104', // оба раздела: правка, только объект OBJ
  author: '00000000-0000-4000-8000-0000000fe105', // «только создавать» ДП/ДС
}
const OBJ = '00000000-0000-4000-8000-0000000fe201'
const OBJ2 = '00000000-0000-4000-8000-0000000fe202'
const DC = '00000000-0000-4000-8000-0000000fe301'
const DC2 = '00000000-0000-4000-8000-0000000fe302' // объект OBJ2 — вне охвата scoped
const DP = '00000000-0000-4000-8000-0000000fe401'
const OWN = '00000000-0000-4000-8000-0000000fe402' // «Новая», автор — author

const FIXTURE = `
  insert into public.roles (key, label, is_system) values ('fm_editor', 'Тест: правка', false), ('fm_viewer', 'Тест: просмотр', false),
    ('fm_author', 'Тест: создание', false) on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('fm_editor', 'dc_requests', true, true), ('fm_editor', 'doc_check_requests', true, true),
    ('fm_viewer', 'dc_requests', true, false), ('fm_viewer', 'doc_check_requests', true, false),
    ('fm_author', 'doc_check_requests', true, false), ('fm_author', 'doc_check_requests_create', true, true);
  insert into public.objects (id, name, address) values ('${OBJ}', 'Объект один', 'А'), ('${OBJ2}', 'Объект два', 'Б');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, object_ids) values
    ('${U.admin}', 'admin', true, false, 'Главный Г. Г.', 'a@example.invalid', '{}'),
    ('${U.editor}', 'fm_editor', true, false, 'Правкин П. П.', 'e@example.invalid', '{}'),
    ('${U.viewer}', 'fm_viewer', true, false, 'Смотров С. С.', 'v@example.invalid', '{}'),
    ('${U.scoped}', 'fm_editor', true, false, 'Охватов О. О.', 's@example.invalid', array['${OBJ}']::uuid[]),
    ('${U.author}', 'fm_author', true, false, 'Авторов А. А.', 'w@example.invalid', '{}');
  insert into public.dc_requests (id, object_id) values ('${DC}', '${OBJ}'), ('${DC2}', '${OBJ2}');
  insert into public.doc_check_requests (id, doc_type, object_id, status) values ('${DP}', 'ds', '${OBJ}', 'in_progress');`

// Две доски: одна логика, разные таблицы и категории.
const BOARDS = [
  { title: 'ДП/ДС', owner: 'doc_check_request', table: 'doc_check_request_comments', folder: 'doc-check-requests', request: DP,
    chat: 'doc_check_chat', moved: 'doc_check_chat_moved', parts: ['doc_check_concept_agreement', 'general'] },
  { title: 'ДС', owner: 'dc_request', table: 'dc_request_comments', folder: 'dc-requests', request: DC,
    chat: 'dc_request_chat', moved: 'dc_request_chat_moved', parts: ['final', 'check_report', 'general'] },
]

describe('Перенос файлов заявок в «Из обсуждения»: файлы миграции', () => {
  it('тела функций и триггер в обеих базах совпадают (кроме отметки пропуска и «.md» — только у Яндекса)', () => {
    const shared = (p) => {
      const text = read(p).replace(/^ {2}SET application_name = 'osp:internal'\n/gm, '')
      const from = text.indexOf('-- ── 1. Заявки ДП/ДС')
      const to = text.indexOf('EXECUTE FUNCTION public.s3_documents_request_posted_keep();')
      assert.ok(from > 0 && to > from, p)
      return text.slice(from, to)
    }
    assert.equal(shared(YANDEX(NAME)), shared(SUPABASE(NAME)))
  })

  it('файл Яндекса проходит запреты migrate.sh: без транзакций, psql, CONCURRENTLY и ролей Supabase', () => {
    const sql = read(YANDEX(NAME)).replace(/--.*$/gm, '')
    assert.doesNotMatch(sql, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(sql, /^\s*\\/m)
    assert.doesNotMatch(sql, /concurrently/i)
    assert.doesNotMatch(sql, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
  })
})

for (const stand of [
  { title: 'Supabase', yandex: false, migration: SUPABASE, check: file('migration', 'backup', 'checks', `${NAME}.sql`), checks: 4 },
  { title: 'база Яндекса (заготовка)', yandex: true, migration: YANDEX, check: file('migration', 'yandex', `${NAME}.check.sql`), checks: 5 },
]) {
  describe(`Перенос файлов заявок в «Из обсуждения»: ${stand.title}`, { skip, timeout: 600000 }, () => {
    let db
    let checkBefore = ''
    const sql = (text) => psqlAt(db.port, text)
    const as = (uid, text, mark = '') => psqlAt(db.port, `begin;
      ${mark}
      set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role: 'authenticated' })}';
      set local role authenticated;
      ${text};
      commit;`)
    // Перенос — как на портале: у Яндекса его делает сервер со служебной отметкой, на прежнем портале — страница.
    const move = (uid, id, category) => as(uid, `update public.s3_documents set doc_category = '${category}' where id = '${id}' returning doc_category`,
      stand.yandex ? "set local application_name = 'osp:internal';" : '')
    const apply = (name) => {
      if (!stand.yandex) return psqlAt(db.port, null, { file: stand.migration(name) })
      return psqlAt(db.port, `set application_name = 'osp:internal'; begin; ${read(stand.migration(name))}; commit;`)
    }
    const check = () => psqlAt(db.port, null, { file: stand.check })
    const count = (out, mark) => out.split('\n').filter((l) => l.startsWith(`${mark} `)).length

    let fileN = 0
    const addFile = (uid, board, { category = 'general', request = board.request, name = 'Скан.pdf' } = {}) => {
      fileN += 1
      return as(uid, `insert into public.s3_documents (owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, doc_category, uploaded_by, sha256)
        values ('${board.owner}', '${request}', '${board.folder}/${request}/m${fileN}-x.pdf', '${name}', 'application/pdf', ${1000 + fileN},
                '${category}', '${uid}', '${String(fileN).padStart(64, 'b')}') returning id`)
    }
    const send = (uid, board, id, request = board.request) => JSON.parse(as(uid,
      `insert into public.${board.table} (request_id, body, attachments) values ('${request}', 'Файл', '["${id}"]'::jsonb) returning attachments`))
    const posted = (uid, board, opts = {}) => {
      const id = addFile(uid, board, { ...opts, category: board.chat })
      send(uid, board, id, opts.request)
      return id
    }
    const category = (id) => sql(`select doc_category from public.s3_documents where id = '${id}'`)

    before(() => {
      db = startSnapshot()
      prepareTalkStand(db, stand.yandex)
      apply(TALK)
      if (stand.yandex) {
        psqlAt(db.port, `grant select, insert on public.dc_request_comments to authenticated;
          create table osp_private.doc_check_file_md (id uuid primary key, source_document_id uuid, size_bytes bigint, sha256 text)`)
      }
      checkBefore = check()
      apply(NAME)
      sql(FIXTURE)
      // Автора заявки ставит база — по вошедшему.
      as(U.author, `insert into public.doc_check_requests (id, doc_type, object_id) values ('${OWN}', 'ds', '${OBJ}')`)
    })
    after(() => db?.stop())

    it('проверка до миграции — FAIL, а не ошибка; после — все OK; миграция повторяется', () => {
      assert.equal(count(checkBefore, 'FAIL'), stand.checks, checkBefore)
      apply(NAME)
      const out = check()
      assert.equal(count(out, 'OK'), stand.checks, out)
      assert.equal(count(out, 'FAIL'), 0, out)
    })

    for (const board of BOARDS) {
      it(`${board.title}: отправленный файл — в каждый раздел и обратно; в сообщении он прежний`, () => {
        const f = posted(U.viewer, board, { name: 'Протокол.pdf' })
        const row = () => sql(`select row_to_json(d)::jsonb - 'doc_category' - 'updated_at' from public.s3_documents d where id = '${f}'`)
        const snapshot = () => sql(`select attachments from public.${board.table} where attachments @> '[{"id":"${f}"}]'`)
        const before = [row(), snapshot()]
        for (const part of board.parts) {
          assert.equal(move(U.editor, f, part), part)
          assert.equal(move(U.editor, f, board.chat), board.chat, `${part} → обратно`)
        }
        // Из раздела в раздел — тоже.
        for (const part of [...board.parts, board.parts[0], board.chat]) assert.equal(move(U.editor, f, part), part)
        assert.deepEqual([row(), snapshot()], before)
      })

      it(`${board.title}: отправленный файл не удалить и не перенаправить ни в каком разделе; имя в разделе — можно`, () => {
        const f = posted(U.editor, board)
        for (const part of [...board.parts, board.chat]) {
          move(U.editor, f, part)
          for (const uid of [U.editor, U.admin, U.viewer]) {
            assert.throws(() => as(uid, `delete from public.s3_documents where id = '${f}'`), /удалить .*нельзя|с правом правки/, `${part}`)
          }
          for (const set of ["s3_key = 'x/y/z.pdf'", `owner_id = '${board.owner === 'dc_request' ? DC2 : OWN}'`]) {
            assert.throws(() => as(U.editor, `update public.s3_documents set ${set} where id = '${f}'`), /нельзя|можно изменить только|запрещ/, `${part}: ${set}`)
          }
        }
        assert.throws(() => as(U.editor, `update public.s3_documents set file_name = 'Б.pdf' where id = '${f}'`), /изменить нельзя/)
        move(U.editor, f, 'general')
        assert.equal(as(U.editor, `update public.s3_documents set file_name = 'Б.pdf' where id = '${f}' returning file_name`), 'Б.pdf')
        assert.equal(sql(`select a->>'file_name' from public.${board.table}, jsonb_array_elements(attachments) a where a->>'id' = '${f}'`), 'Скан.pdf')
      })

      it(`${board.title}: файл раздела в «Из обсуждения» — своей категорией; удаляется как обычный; черновик обсуждения не переносится`, () => {
        const f = addFile(U.editor, board)
        assert.throws(() => move(U.editor, f, board.chat), /перенести в обсуждение/)
        assert.equal(move(U.editor, f, board.moved), board.moved)
        assert.equal(sql(`select count(*) from public.${board.table} where attachments @> '[{"id":"${f}"}]'`), '0', 'сообщения нет')
        assert.throws(() => send(U.editor, board, f), /./, 'к сообщению он не прикладывается')
        for (const part of [...board.parts, board.moved]) assert.equal(move(U.editor, f, part), part)
        assert.equal(as(U.editor, `delete from public.s3_documents where id = '${f}' returning id`), f)

        const draft = addFile(U.editor, board, { category: board.chat })
        for (const part of [...board.parts, board.moved]) assert.throws(() => move(U.editor, draft, part), /изменить нельзя/, part)
        assert.equal(category(draft), board.chat)
      })

      it(`${board.title}: право — правка раздела; вместе с переносом ничего другого не поменять`, () => {
        const f = posted(U.viewer, board)
        assert.throws(() => move(U.viewer, f, 'general'), /нельзя|с правом правки/, 'отправитель с одним просмотром')
        assert.throws(() => as(U.editor, `update public.s3_documents set doc_category = 'general', file_name = 'Иначе.pdf' where id = '${f}'`,
          stand.yandex ? "set local application_name = 'osp:internal';" : ''), /изменить нельзя/)
        assert.throws(() => move(U.editor, f, 'что-то'), /изменить нельзя/)
        assert.equal(category(f), board.chat)
      })
    }

    it('ДС: охват по объектам; чужую заявку не трогает и тот, кто правит раздел', () => {
      const board = BOARDS[1]
      const mine = posted(U.editor, board)
      assert.equal(move(U.scoped, mine, 'final'), 'final')
      const foreign = posted(U.editor, board, { request: DC2 })
      assert.throws(() => move(U.scoped, foreign, 'final'), /изменить нельзя/)
      assert.equal(category(foreign), board.chat)
    })

    it('ДС: заявку удалили насовсем — отправленный файл из раздела убирает администратор', () => {
      const board = BOARDS[1]
      const r = sql(`insert into public.dc_requests (object_id) values ('${OBJ}') returning id`)
      const f = posted(U.editor, board, { request: r })
      move(U.editor, f, 'final')
      assert.throws(() => as(U.admin, `delete from public.s3_documents where id = '${f}'`), /удалить или заменить его нельзя/)
      as(U.admin, `delete from public.dc_requests where id = '${r}'`)
      assert.equal(as(U.admin, `delete from public.s3_documents where id = '${f}' returning id`), f)
    })

    it('ДП/ДС: автор переносит файлы своей заявки в «Новых», дальше — нет; в истории — «Файл перенесён» с разделами', () => {
      const board = BOARDS[0]
      const f = posted(U.author, board, { request: OWN, name: 'Письмо.pdf' })
      const own = addFile(U.author, board, { request: OWN, name: 'Смета.pdf' })
      assert.equal(move(U.author, f, 'general'), 'general')
      assert.equal(move(U.author, own, board.moved), board.moved)
      assert.deepEqual(sql(`select description from public.doc_check_request_audit_log where request_id = '${OWN}' and event_type = 'file_moved'
        order by changed_at`).split('\n'), ['Письмо.pdf: Обсуждение → Загружаемые документы', 'Смета.pdf: Загружаемые документы → Из обсуждения'])
      sql(`update public.doc_check_requests set status = 'in_progress' where id = '${OWN}'`)
      assert.throws(() => move(U.author, f, board.chat), /с правом правки/)
      assert.throws(() => move(U.author, own, 'general'), /с правом правки/)
    })

    if (stand.yandex) {
      it('«.md» к файлу обсуждения ДС: в «Истории» без имени файла, к файлу раздела — с именем', () => {
        const board = BOARDS[1]
        const f = posted(U.editor, board, { name: 'Письмо.pdf' })
        const log = () => sql(`select description from public.dc_request_audit_log where field_name = 'file_md' order by changed_at desc limit 1`)
        const write = () => sql(`select osp_private.doc_check_md_history('${DC}', 'file_attached', 'Письмо.pdf', null,
          row(gen_random_uuid(), '${f}', 10, 'x')::osp_private.doc_check_file_md, 'Правкин П. П.', 'fm_editor')`)
        write()
        assert.equal(log(), 'Текст .md: файл из обсуждения')
        move(U.editor, f, 'general')
        write()
        assert.equal(log(), 'Текст .md: Письмо.pdf')
      })
    }

    it('откат: отправленные файлы — снова в обсуждении, перенесённые — в рабочих; повторное применение возвращает правила', () => {
      const ids = BOARDS.map((board) => {
        const sent = posted(U.editor, board)
        move(U.editor, sent, board.parts[0])
        const own = addFile(U.editor, board)
        move(U.editor, own, board.moved)
        return { board, sent, own }
      })
      const total = sql('select count(*) from public.s3_documents')
      const rollback = () => psqlAt(db.port, read(ROLLBACK)) // отметку служебной операции откат ставит сам
      rollback()
      rollback()
      assert.equal(sql('select count(*) from public.s3_documents'), total)
      for (const { board, sent, own } of ids) {
        assert.equal(category(sent), board.chat)
        assert.equal(category(own), 'general')
        assert.throws(() => move(U.editor, sent, 'general'), /изменить нельзя/)
        assert.throws(() => as(U.editor, `delete from public.s3_documents where id = '${sent}'`), /удалить нельзя/)
      }
      assert.match(check(), /^FAIL /m)
      apply(NAME)
      assert.doesNotMatch(check(), /^FAIL/m)
      for (const { board, sent } of ids) assert.equal(move(U.editor, sent, board.parts[0]), board.parts[0])
    })

    // На стенде запросы идут суперпользователем — политики его не касаются. В базе Яндекса учётка-владелец обычная, и строки ей видны
    // только со служебной отметкой: без неё откат прошёл бы без ошибки и не вернул бы ни одного файла.
    it('откат обычной учёткой-владельцем: места файлов возвращаются, отметку ставит сам файл', { skip: !stand.yandex && 'только база Яндекса' }, () => {
      const tables = ['s3_documents', ...BOARDS.map((b) => b.table), 'doc_check_requests', 'dc_requests']
      const functions = ['s3_documents_request_posted_keep', 's3_documents_doc_check_guard', 's3_documents_doc_check_history', 's3_documents_dc_chat_guard']
      sql(`create role fm_owner nosuperuser;
        grant usage, create on schema public to fm_owner;
        grant usage on schema osp_private, auth to fm_owner;
        grant execute on all functions in schema osp_private, auth, public to fm_owner;
        ${tables.map((t) => `alter table public.${t} owner to fm_owner; alter table public.${t} force row level security;
          create policy fm_service on public.${t} using (osp_private.bypass()) with check (osp_private.bypass());`).join('\n')}
        ${functions.map((f) => `alter function public.${f}() owner to fm_owner;`).join('\n')}`)
      const ids = BOARDS.map((board) => {
        const sent = posted(U.editor, board)
        move(U.editor, sent, board.parts[0])
        const own = addFile(U.editor, board)
        move(U.editor, own, board.moved)
        return { board, sent, own }
      })
      assert.equal(psqlAt(db.port, 'set session authorization fm_owner; select count(*) from public.s3_documents').split('\n').at(-1), '0', 'без отметки владелец строк не видит')
      psqlAt(db.port, `set session authorization fm_owner; ${read(ROLLBACK)}`)
      for (const { board, sent, own } of ids) {
        assert.equal(category(sent), board.chat)
        assert.equal(category(own), 'general')
      }
    })
  })
}
