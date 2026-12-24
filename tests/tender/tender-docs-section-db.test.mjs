// Раздел карточки документа тендера (миграция 20270314_tender_docs_section, обе базы): столбец tender_docs.section
// (tz | schedule | bsm, пусто — «Прочие»), итоговая карточка (is_final) раздела не имеет, индекс (tender_id, section).
// Проверяем на слепке схемы прода (Docker): допустимые значения; итоговая карточка с разделом — отказ при вставке и при правке
// с любой стороны; права на таблицу прежние (сотрудник пишет, подрядчик и гость — нет); проверка для прода до миграции — FAIL,
// а не ошибка, после — все OK; повтор безопасен; откат убирает столбец, карточки остаются («Прочие»), миграция ложится снова.
// Вариант Яндекса — тем же слепком с заготовкой закрытой схемы базы Яндекса (osp_private, osp_meta, правила tender_docs как после
// загрузки): .check.sql миграции — все OK. Настоящий migrate.sh на копии прода здесь не запускается (копии нет в репозитории).
// 20270412_tender_docs_section_analysis (только Яндекс) — в том же стенде: значение 'analysis' («Прочие документы» анализа),
// проверка до и после, откат отказывает при карточках analysis и ничего не меняет.
// Нужны Docker и psql. Люди, тендеры и названия вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'

const NAME = '20270314_tender_docs_section'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const ANL = '20270412_tender_docs_section_analysis'
const ANL_YANDEX = file('migration', 'yandex', `${ANL}.sql`)
const ANL_YANDEX_CHECK = file('migration', 'yandex', `${ANL}.check.sql`)
const ANL_CHECK = file('migration', 'backup', 'checks', `${ANL}.sql`)
const ANL_ROLLBACK = file('migration', 'rollback', `${ANL}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const skip = skipReason()

const U = {
  employee: '00000000-0000-4000-8000-00000000f301',
  contractor: '00000000-0000-4000-8000-00000000f302',
  stranger: '00000000-0000-4000-8000-00000000f303',
}
const OBJ = '00000000-0000-4000-8000-00000000f401'
const T1 = '00000000-0000-4000-8000-00000000f501'
const T2 = '00000000-0000-4000-8000-00000000f502'
const CP = '00000000-0000-4000-8000-00000000f601'

const SEED = `
  insert into public.counterparties (id, name) values ('${CP}', 'ООО Тест разделов');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id) values
    ('${U.employee}', 'engineer', true, false, 'Инженеров И. И.', null),
    ('${U.contractor}', 'contractor', true, false, 'Подрядов П. П.', '${CP}');
  insert into public.objects (id, name, address) values ('${OBJ}', 'ЖК Разделы', 'Москва');
  insert into public.tenders (id, work_description, object_id, status) values
    ('${T1}', 'ОВ и ВК', '${OBJ}', 'Идет тендерная процедура'),
    ('${T2}', 'Электрика', '${OBJ}', 'Идет тендерная процедура');`

const card = (tender, title, section = null, final = false) =>
  `insert into public.tender_docs (tender_id, title, section, is_final) values ('${tender}', '${title}', ${section === null ? 'null' : `'${section}'`}, ${final})`
// Карточки, как они лежат до миграции: столбца раздела ещё нет.
const OLD_CARDS = `insert into public.tender_docs (tender_id, title, is_final) values
  ('${T1}', 'Старая карточка', false), ('${T1}', 'Итог до миграции', true)`
const sectionOf = (title) => `select coalesce(section, '—') from public.tender_docs where title = '${title}'`

// Слепок прода с заготовкой закрытой схемы базы Яндекса: правила tender_docs как после загрузки копии.
function startYandexStand() {
  const db = startSnapshot()
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  // Заготовка базы Яндекса: закрытая схема и правила tender_docs, как после загрузки копии (FORCE RLS + пропуск служебных операций).
  psqlAt(db.port, `
    CREATE SCHEMA IF NOT EXISTS osp_private;
    CREATE SCHEMA IF NOT EXISTS osp_meta;
    CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
      PRIMARY KEY (schema_name, table_name, policy_name));
    CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' $$;
    ALTER TABLE public.tender_docs FORCE ROW LEVEL SECURITY;
    CREATE POLICY osp_internal ON public.tender_docs FOR ALL TO PUBLIC
      USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));`)
  return db
}

describe('Раздел карточки документа тендера: файлы миграции, проверок, отката и шлюз', () => {
  it('миграция Яндекса: только SQL (без BEGIN/COMMIT, команд psql, CONCURRENTLY и ролей Supabase), повтор безопасен', () => {
    const code = stripComments(read(YANDEX))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.match(code, /ADD COLUMN IF NOT EXISTS section text/)
    assert.match(code, /DROP CONSTRAINT IF EXISTS tender_docs_section_check/)
    assert.match(code, /CREATE INDEX IF NOT EXISTS idx_tender_docs_section/)
    // Прав и служебных функций у миграции нет: правила таблицы не меняются.
    assert.doesNotMatch(code, /\b(POLICY|GRANT|REVOKE|SECURITY DEFINER|osp:allow)\b/)
  })

  it('проверки только читают каталог; откат удаляет столбец, а не карточки', () => {
    for (const f of [CHECK, YANDEX_CHECK]) {
      const code = stripComments(read(f)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
      assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/, f)
    }
    const rb = stripComments(read(ROLLBACK))
    assert.match(rb, /DROP COLUMN IF EXISTS section/)
    assert.doesNotMatch(rb, /DROP TABLE|TRUNCATE|DELETE FROM/i)
  })

  it('шлюз не меняется: у tender_docs нет ограничения по столбцам, столбец section в списки не вносится', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    const allow = JSON.parse(read(path.join(dir, 'allow.json')))
    const sections = JSON.parse(read(path.join(dir, 'db-sections.json')))
    assert.deepEqual(allow.tables.tender_docs, { authenticated: ['delete', 'insert', 'select', 'update'] })
    assert.doesNotMatch(JSON.stringify(sections.tables.tender_docs), /columns|section"/)
    for (const name of ['allow-contractor.json', 'allow-self-contractor.json']) {
      assert.equal(JSON.parse(read(path.join(dir, name))).tables.tender_docs, undefined, `${name}: подрядчику карточки документов не открыты`)
    }
  })
})

describe('Раздел карточки документа тендера: база (Supabase)', { skip, timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text, role = 'authenticated') => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role })}';
    set local role ${role};
    ${text};
    commit;`)
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))

  before(() => {
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    sql(SEED)
    sql(OLD_CARDS)
    checkBefore = psqlAt(db.port, null, { file: CHECK })
  })
  after(() => db?.stop())

  it('до миграции проверка для прода — FAIL, а не ошибка; столбца нет', () => {
    assert.equal(lines(checkBefore).length, 6, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 6, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL tender_docs\.section/m)
    assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'tender_docs' and column_name = 'section'`), '0')
  })

  it('после миграции — все OK; повтор миграции безопасен; прежние карточки — в «Прочих»', () => {
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(lines(out).filter((l) => l.startsWith('OK ')).length, 6, out)
    assert.equal(sql(`select count(*) from public.tender_docs where section is not null`), '0', 'данные не переносятся')
    assert.equal(sql(`select count(*) from public.tender_docs`), '2', 'карточки на месте')
  })

  it('допустимые значения: tz, schedule, bsm и пусто; любое другое — отказ ограничения', () => {
    for (const s of ['tz', 'schedule', 'bsm']) {
      sql(card(T1, `Раздел ${s}`, s))
      assert.equal(sql(sectionOf(`Раздел ${s}`)), s)
    }
    sql(card(T1, 'Без раздела'))
    assert.equal(sql(sectionOf('Без раздела')), '—')
    for (const bad of ['other', '', 'TZ', 'tz ', 'final', 'Прочие']) {
      assert.throws(() => sql(card(T1, `Плохой «${bad}»`, bad)), /tender_docs_section_check/, JSON.stringify(bad))
    }
    // Перенос между разделами и возврат в «Прочие» — обычная правка.
    sql(`update public.tender_docs set section = 'bsm' where title = 'Раздел tz'`)
    assert.equal(sql(sectionOf('Раздел tz')), 'bsm')
    sql(`update public.tender_docs set section = null where title = 'Раздел tz'`)
    assert.equal(sql(sectionOf('Раздел tz')), '—')
    assert.throws(() => sql(`update public.tender_docs set section = 'x' where title = 'Раздел tz'`), /tender_docs_section_check/)
  })

  it('итоговая карточка с разделом — отказ: вставка, перенос итога в раздел, итог из карточки раздела; итог без раздела — как прежде', () => {
    assert.throws(() => sql(card(T2, 'Итог с разделом', 'tz', true)), /tender_docs_final_section_check/)
    assert.throws(() => sql(`update public.tender_docs set section = 'schedule' where title = 'Итог до миграции'`), /tender_docs_final_section_check/)
    assert.throws(() => sql(`update public.tender_docs set is_final = true where title = 'Раздел schedule'`), /tender_docs_final_section_check|uq_tender_docs_final/)
    // Итог тендера без раздела; второй итог на тендер по-прежнему запрещён отдельным индексом.
    sql(card(T2, 'Итог T2', null, true))
    assert.throws(() => sql(card(T2, 'Второй итог T2', null, true)), /uq_tender_docs_final/)
    // Одной правкой: итог становится карточкой раздела — можно, раздел и итог вместе — нельзя.
    sql(`update public.tender_docs set is_final = false, section = 'bsm' where title = 'Итог T2'`)
    assert.equal(sql(sectionOf('Итог T2')), 'bsm')
    assert.throws(() => sql(`update public.tender_docs set is_final = true where title = 'Итог T2'`), /tender_docs_final_section_check/)
    sql(`update public.tender_docs set is_final = true, section = null where title = 'Итог T2'`)
    assert.equal(sql(`select is_final::text || coalesce(section, '—') from public.tender_docs where title = 'Итог T2'`), 'true—')
    assert.equal(sql(`select count(*) from public.tender_docs where is_final and section is not null`), '0')
  })

  it('права на таблицу прежние: сотрудник читает и пишет раздел, подрядчик и гость — ничего', () => {
    const count = `select count(*) from public.tender_docs where tender_id = '${T1}'`
    const total = sql(count)
    assert.equal(as(U.employee, count), total)
    as(U.employee, card(T1, 'Карточка сотрудника', 'schedule'))
    assert.equal(as(U.employee, `update public.tender_docs set section = 'tz' where title = 'Карточка сотрудника' returning section`), 'tz')
    assert.throws(() => as(U.employee, card(T2, 'Итог сотрудника с разделом', 'tz', true)), /tender_docs_final_section_check/)

    for (const u of [U.contractor, U.stranger]) {
      assert.equal(as(u, count), '0', `${u}: строк не видно`)
      assert.throws(() => as(u, card(T1, 'Чужая карточка', 'bsm')), /row-level security/, u)
      assert.equal(as(u, `with x as (update public.tender_docs set section = 'bsm' returning 1) select count(*) from x`), '0')
      assert.equal(as(u, `with x as (delete from public.tender_docs returning 1) select count(*) from x`), '0')
    }
    // Гость: таблица ему не выдана или правила не пускают — строк не видно, записать нельзя.
    const guestCount = (() => { try { return as(U.stranger, count, 'anon') } catch (e) { return /permission denied/.test(e.message) ? '0' : e.message } })()
    assert.equal(guestCount, '0', 'гость: строк не видно')
    assert.throws(() => as(U.stranger, card(T1, 'Гость', 'bsm'), 'anon'), /row-level security|permission denied/)
    assert.equal(sql(sectionOf('Карточка сотрудника')), 'tz', 'чужие правки ничего не изменили')
  })

  it('проверка для прода после миграции видит поломку: итог с разделом не ложится, но снятое ограничение — FAIL', () => {
    sql(`alter table public.tender_docs drop constraint tender_docs_final_section_check`)
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL итоговый документ раздела не имеет/m)
    sql(`update public.tender_docs set section = 'tz' where title = 'Итог до миграции'`)
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL итоговой карточки с разделом нет/m)
    sql(`update public.tender_docs set section = null where title = 'Итог до миграции'`)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
  })

  it('откат: столбца, ограничений и индекса нет, карточки остались («Прочие»); повтор отката безопасен; миграция ложится снова', () => {
    const total = sql(`select count(*) from public.tender_docs`)
    sql(`update public.tender_docs set section = 'tz' where title = 'Старая карточка'`)
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'tender_docs' and column_name = 'section'`), '0')
    assert.equal(sql(`select count(*) from pg_constraint where conrelid = 'public.tender_docs'::regclass and conname like 'tender_docs\\_%section\\_check'`), '0')
    assert.equal(sql(`select count(*) from pg_indexes where tablename = 'tender_docs' and indexname = 'idx_tender_docs_section'`), '0')
    assert.equal(sql(`select count(*) from public.tender_docs`), total, 'карточки на месте')
    assert.equal(sql(`select count(*) from public.tender_docs where is_final`), '2', 'итоговые на месте')
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL /m)
    // Без столбца итоговая карточка и обычные карточки пишутся как до миграции.
    sql(`insert into public.tender_docs (tender_id, title) values ('${T1}', 'После отката')`)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: CHECK }), /^FAIL/m)
    assert.equal(sql(`select count(*) from public.tender_docs where section is not null`), '0', 'разделы после отката не сохраняются — все карточки в «Прочих»')
  })
})

describe('Раздел карточки документа тендера: вариант базы Яндекса', { skip, timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))

  before(() => {
    db = startYandexStand()
    sql(SEED)
    sql(OLD_CARDS)
    checkBefore = psqlAt(db.port, null, { file: YANDEX_CHECK })
  })
  after(() => db?.stop())

  it('.check.sql до миграции — FAIL, а не ошибка; после миграции (и её повтора) — все OK', () => {
    assert.equal(lines(checkBefore).length, 6, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 6, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL tender_docs\.section/m)
    psqlAt(db.port, null, { file: YANDEX })
    psqlAt(db.port, null, { file: YANDEX })
    const out = psqlAt(db.port, null, { file: YANDEX_CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(lines(out).filter((l) => l.startsWith('OK ')).length, 6, out)
    assert.equal(sql(`select count(*) from public.tender_docs where section is not null`), '0')
  })

  it('те же ограничения, что в Supabase-варианте: допустимые значения, итог без раздела', () => {
    for (const s of ['tz', 'schedule', 'bsm']) sql(`set application_name = 'osp:internal'; ${card(T1, `Раздел ${s}`, s)}`)
    assert.throws(() => sql(card(T1, 'Плохой', 'other')), /tender_docs_section_check/)
    assert.throws(() => sql(card(T2, 'Итог с разделом', 'tz', true)), /tender_docs_final_section_check/)
    assert.throws(() => sql(`update public.tender_docs set section = 'tz' where title = 'Итог до миграции'`), /tender_docs_final_section_check/)
    assert.equal(sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'tender_docs_final_section_check'`),
      'CHECK (((NOT is_final) OR (section IS NULL)))')
  })

  it('откат (тот же файл, что и для Supabase) применим к базе Яндекса; миграция ложится снова', () => {
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'tender_docs' and column_name = 'section'`), '0')
    assert.match(psqlAt(db.port, null, { file: YANDEX_CHECK }), /^FAIL /m)
    psqlAt(db.port, null, { file: YANDEX })
    assert.doesNotMatch(psqlAt(db.port, null, { file: YANDEX_CHECK }), /^FAIL/m)
  })
})

describe('«Прочие документы» анализа (20270412): файлы миграции, проверок и отката', () => {
  it('миграция — только SQL, без прав и правил; проверка и её копия совпадают и только читают; откат одной транзакцией, с отметкой службы', () => {
    const code = stripComments(read(ANL_YANDEX))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.doesNotMatch(code, /\b(POLICY|GRANT|REVOKE|SECURITY DEFINER|osp:allow)\b/)
    assert.match(code, /DROP CONSTRAINT IF EXISTS tender_docs_section_check/)
    assert.match(code, /CHECK \(section IN \('tz', 'schedule', 'bsm', 'analysis'\)\)/)

    assert.equal(read(ANL_CHECK), read(ANL_YANDEX_CHECK), 'копия проверки для копий прода — дословная')
    const check = stripComments(read(ANL_CHECK)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(check, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/)

    const rb = stripComments(read(ANL_ROLLBACK))
    assert.match(rb, /^BEGIN;$/m)
    assert.match(rb, /^COMMIT;$/m)
    assert.match(rb, /SET LOCAL lock_timeout = '10s';/)
    assert.match(rb, /SET LOCAL application_name = 'osp:internal';/)
    assert.doesNotMatch(rb.replace(/'(?:[^']|'')*'/g, "''"), /DROP COLUMN|DELETE FROM|TRUNCATE|\bUPDATE\b/i)
  })
})

describe('«Прочие документы» анализа (20270412): база Яндекса', { skip, timeout: 600000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const internal = (text) => sql(`set application_name = 'osp:internal'; ${text}`)
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))
  const constraint = () => sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'tender_docs_section_check'`)

  before(() => {
    db = startYandexStand()
    sql(SEED)
    sql(OLD_CARDS)
    checkBefore = psqlAt(db.port, null, { file: ANL_YANDEX_CHECK })
  })
  after(() => db?.stop())

  it('до миграции — FAIL без ошибки (и без столбца раздела, и после 20270314); после неё (и повтора) — все OK, проверка 20270314 тоже', () => {
    assert.equal(lines(checkBefore).length, 3, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 3, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL допустимые разделы/m)
    psqlAt(db.port, null, { file: YANDEX })
    assert.match(psqlAt(db.port, null, { file: ANL_YANDEX_CHECK }), /^FAIL допустимые разделы/m)
    psqlAt(db.port, null, { file: ANL_YANDEX })
    psqlAt(db.port, null, { file: ANL_YANDEX })
    const out = psqlAt(db.port, null, { file: ANL_YANDEX_CHECK })
    assert.equal(lines(out).filter((l) => l.startsWith('OK ')).length, 3, out)
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.doesNotMatch(psqlAt(db.port, null, { file: YANDEX_CHECK }), /^FAIL/m, 'прежняя проверка раздела не сломана')
    assert.equal(sql(`select count(*) from public.tender_docs where section is not null`), '0', 'данные не переносятся')
  })

  it('значения: analysis ложится, посторонние — отказ; итоговая карточка раздела не получает', () => {
    internal(card(T1, 'Расчёт', 'analysis'))
    assert.equal(sql(sectionOf('Расчёт')), 'analysis')
    for (const bad of ['other', '', 'Прочие']) assert.throws(() => sql(card(T1, `Плохой «${bad}»`, bad)), /tender_docs_section_check/, JSON.stringify(bad))
    assert.throws(() => sql(card(T2, 'Итог с анализом', 'analysis', true)), /tender_docs_final_section_check/)
  })

  it('откат отказывает при карточках analysis и ничего не меняет; после переноса проходит, повтор безопасен; миграция ложится снова', () => {
    assert.throws(() => psqlAt(db.port, null, { file: ANL_ROLLBACK }), /Откат 20270412 отказан/)
    assert.match(constraint(), /'analysis'/, 'ограничение на месте')
    assert.equal(sql(sectionOf('Расчёт')), 'analysis')
    internal(`update public.tender_docs set section = null where section = 'analysis'`)
    psqlAt(db.port, null, { file: ANL_ROLLBACK })
    psqlAt(db.port, null, { file: ANL_ROLLBACK })
    assert.doesNotMatch(constraint(), /'analysis'/)
    assert.match(psqlAt(db.port, null, { file: ANL_YANDEX_CHECK }), /^FAIL допустимые разделы/m)
    assert.throws(() => sql(card(T1, 'Расчёт после отката', 'analysis')), /tender_docs_section_check/)
    internal(card(T1, 'ТЗ после отката', 'tz'))
    psqlAt(db.port, null, { file: ANL_YANDEX })
    assert.doesNotMatch(psqlAt(db.port, null, { file: ANL_YANDEX_CHECK }), /^FAIL/m)
  })

  it('без столбца раздела (откатана и 20270314) откат 20270412 ничего не делает и не падает', () => {
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ANL_ROLLBACK })
    assert.equal(sql(`select count(*) from information_schema.columns where table_name = 'tender_docs' and column_name = 'section'`), '0')
    assert.equal(sql(`select count(*) from pg_constraint where conrelid = 'public.tender_docs'::regclass and conname = 'tender_docs_section_check'`), '0')
  })
})
