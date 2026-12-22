// Представления и функции из allow.json не отдают строки counterparties — по каталогу базы, а не по тексту миграций (этап 2 «Контур.Фокус», шаг A2).
//
// Текстовая проверка (tests/osp-api/db-protected-columns.test.mjs) ищет «c.*», «RETURNS SETOF counterparties» регулярными выражениями по файлам и не поймает,
// например, обычное «SELECT * FROM public.counterparties» в будущем представлении. Здесь то же проверяет сама база:
//   • представления из allow.tables (в том числе через другие представления): information_schema.view_column_usage × шесть защищённых колонок — пусто;
//   • функции из allow.rpc: pg_proc.prorettype = public.counterparties (и SETOF, и массив, и OUT-параметр такого типа) — пусто; тела, которые отдают строку
//     контрагента как json (to_jsonb(c), row_to_json(cp)), — пусто.
// Стенд — слепок схемы прода с мини-заготовкой базы Яндекса (startFocusBaseStand: реестры, ключи API, «Обмен справочников», журнал действий) и НАСТОЯЩИМИ
// миграциями этапа 2 — 20270330 (пять колонок counterparties, таблица заданий, триггеры), 20270331 (семейство ключей) и 20270405 (колонка focus_details), как на базе после выкладки. Ранее колонки
// добавлялись вручную, потому что миграции на ветке не было. Самопроверка: на заведомо плохих представлениях и функциях, созданных в той же базе, audit() находит
// их — иначе «пусто» ничего не значит. Нужен Docker; под flock тяжёлых прогонов.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, psqlAt } from './lib/stand.mjs'
import { startFocusBaseStand } from './lib/focus-stand.mjs'

const DATA = path.join(ROOT, 'server', 'osp-api', 'src', 'data')
const read = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'))
const PROTECTED = read('db-protected-columns.json').tables.counterparties.protected
const array = (names) => `array[${names.map((n) => `'${n.replace(/'/g, "''")}'`).join(', ')}]::text[]`

// → { views: [{ view, column }], functions: [{ name, why }], found: { views, functions } }
function audit(port, { views, functions }) {
  const sql = (text) => psqlAt(port, text).split('\n').filter(Boolean).map((l) => l.split('|'))
  // Представления из списка, которые есть в базе (relkind v — обычные, m — материализованные).
  const existingViews = sql(`select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm') and c.relname = any(${array(views)})`).map((r) => r[0])
  // Колонки counterparties, которые представление использует прямо или через другие представления.
  const usage = existingViews.length ? sql(`
    with recursive u as (
      select view_name, table_name, column_name from information_schema.view_column_usage where view_schema = 'public' and table_schema = 'public'
    ), walk as (
      select view_name as root, table_name, column_name from u where view_name = any(${array(existingViews)})
      union
      select w.root, u.table_name, u.column_name from walk w join u on u.view_name = w.table_name
    )
    select distinct root, column_name from walk where table_name = 'counterparties' and column_name = any(${array(PROTECTED)}) order by 1, 2`) : []
  // Материализованные представления information_schema не знает — их зависимости смотрим по pg_depend (прямые).
  const matviews = existingViews.length ? sql(`
    select distinct c.relname, a.attname
    from pg_class c join pg_rewrite r on r.ev_class = c.oid
    join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
    join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
    where c.relkind = 'm' and c.relname = any(${array(existingViews)}) and d.refobjid = 'public.counterparties'::regclass and a.attname = any(${array(PROTECTED)})`) : []
  const fns = sql(`
    select p.proname, p.prorettype::regtype::text, p.proretset, coalesce(p.proallargtypes @> array['public.counterparties'::regtype::oid], false),
           p.prosrc ~* '(to_jsonb|to_json|row_to_json|jsonb_agg|json_agg)\\(\\s*(c|cp|counterparties)\\s*\\)' or p.prosrc ~* '\\m(c|cp|counterparties)\\.\\*'
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any(${array(functions)})`)
  const bad = []
  for (const [name, ret, , outParam, body] of fns) {
    if (ret === 'counterparties' || ret === 'counterparties[]' || ret === 'public.counterparties' || ret === 'public.counterparties[]') bad.push({ name, why: `возвращает ${ret}` })
    else if (outParam === 't') bad.push({ name, why: 'OUT-параметр типа counterparties' })
    else if (body === 't') bad.push({ name, why: 'тело отдаёт строку контрагента целиком (to_jsonb(c), c.*)' })
  }
  return {
    views: [...usage, ...matviews].map(([view, column]) => ({ view, column })),
    functions: bad,
    found: { views: existingViews.length, functions: new Set(fns.map((r) => r[0])).size },
  }
}

describe('представления и функции шлюза не отдают строки counterparties: проверка по каталогу базы', { skip: skipReason(), timeout: 900000 }, () => {
  let db
  let tmp
  before(() => {
    const stand = startFocusBaseStand()
    ;({ db, tmp } = stand)
    try {
      // Статус «Неактивна» (20270317) — как у воркера: слепок прода его ещё не знает; затем миграции этапа 2 как есть.
      for (const m of ['20270317_counterparty_status_inactive', '20270330_counterparty_focus', '20270331_api_keys_counterparties', '20270405_counterparty_focus_details']) {
        psqlAt(db.port, null, { file: path.join(ROOT, 'migration', 'yandex', `${m}.sql`) })
      }
      const columns = psqlAt(db.port, `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'counterparties'
        and column_name = any(${array(PROTECTED)}) order by 1`).split('\n').filter(Boolean)
      if (columns.join(',') !== [...PROTECTED].sort().join(',')) throw new Error(`после миграций 20270330 и 20270405 у counterparties нет всех защищённых колонок: ${columns}`)
    } catch (e) {
      db.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
      throw e
    }
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('самопроверка: заведомо плохие представления и функции находятся, хорошие — нет', () => {
    psqlAt(db.port, `
      create view public.zz_audit_star as select * from public.counterparties;
      create view public.zz_audit_cols as select c.id, c.name, c.ogrn from public.counterparties c;
      create view public.zz_audit_nested as select id, name from public.zz_audit_cols;
      create view public.zz_audit_ok as select id, name, inn from public.counterparties;
      create function public.zz_audit_setof() returns setof public.counterparties language sql stable as $$ select * from public.counterparties $$;
      create function public.zz_audit_row() returns public.counterparties language sql stable as $$ select * from public.counterparties limit 1 $$;
      create function public.zz_audit_json() returns jsonb language sql stable as $$ select to_jsonb(c) from public.counterparties c limit 1 $$;
      create function public.zz_audit_ok() returns table (id uuid, name text) language sql stable as $$ select id, name from public.counterparties $$;`)
    const r = audit(db.port, {
      views: ['zz_audit_star', 'zz_audit_cols', 'zz_audit_nested', 'zz_audit_ok'],
      functions: ['zz_audit_setof', 'zz_audit_row', 'zz_audit_json', 'zz_audit_ok'],
    })
    assert.deepEqual(r.found, { views: 4, functions: 4 })
    const byView = new Map()
    for (const { view, column } of r.views) byView.set(view, [...(byView.get(view) || []), column])
    assert.deepEqual([...byView.keys()].sort(), ['zz_audit_cols', 'zz_audit_nested', 'zz_audit_star'], 'ok-представление не найдено, плохие и вложенное — найдены')
    assert.deepEqual(byView.get('zz_audit_star').sort(), [...PROTECTED].sort(), 'SELECT * после добавления колонок берёт все шесть')
    assert.deepEqual(byView.get('zz_audit_cols'), ['ogrn'])
    assert.deepEqual(byView.get('zz_audit_nested'), ['ogrn'], 'через другое представление')
    assert.deepEqual(r.functions.map((f) => f.name).sort(), ['zz_audit_json', 'zz_audit_row', 'zz_audit_setof'])
    // Проверка без колонок в списке не нашла бы ничего: тест, который не может упасть, ничего не доказывает.
    assert.ok(PROTECTED.length === 6)
  })

  it('представления из allow.tables и функции из allow.rpc, которые есть в базе, не используют защищённые колонки и не возвращают строки counterparties', (t) => {
    const allow = read('allow.json')
    const r = audit(db.port, { views: Object.keys(allow.tables), functions: Object.keys(allow.rpc) })
    t.diagnostic(`в базе найдено представлений ${r.found.views} (из ${Object.keys(allow.tables).length} имён allow.tables, остальные — таблицы или создаются миграциями Яндекса), функций ${r.found.functions} (из ${Object.keys(allow.rpc).length})`)
    assert.ok(r.found.views >= 4, `представлений найдено ${r.found.views}: без них проверка пуста`)
    assert.ok(r.found.functions >= 20, `функций найдено ${r.found.functions}: без них проверка пуста`)
    assert.deepEqual(r.views, [], 'представление использует защищённую колонку counterparties')
    assert.deepEqual(r.functions, [], 'функция возвращает строку counterparties')
  })
})
