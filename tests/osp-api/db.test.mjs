// Обёртка транзакции osp-api (server/osp-api/src/lib/db.js) на настоящем PostgreSQL.
// Проверяем гарантии, на которых держится «одна учётка базы — права проверяет API»:
//   • читающая операция не может изменить данные;
//   • «кто вошёл», роль и таймауты не переходят к следующему запросу на том же подключении;
//   • ошибка откатывает всё; испорченное подключение в пул не возвращается;
//   • запрос — одна параметризованная команда;
//   • второй замок (роль authenticated) включается только для операций пользователя.
// Нужны зависимости сервера (npm ci --prefix server/osp-api) и PostgreSQL (бинарники или Docker).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TestDatabase, pgAvailable } from '../psdc/lib/pg.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = !fs.existsSync(path.join(SERVER, 'node_modules', 'pg')) ? 'нет зависимостей: npm ci --prefix server/osp-api'
  : !pgAvailable() ? 'нет PostgreSQL (бинарники или Docker)' : false

const ADMIN = { userId: '11111111-1111-4111-8111-111111111111', email: 'admin@example.ru' }
const USER = { userId: '22222222-2222-4222-8222-222222222222', email: 'user@example.ru' }

// База «как у портала»: «кто вошёл» читается из настройки транзакции, строки делит правило таблицы.
const SETUP = `
create role authenticated nologin;
create role api_login login password 'api-test' in role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                         nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $$;
grant usage on schema auth to authenticated;
create table public.notes(id int primary key, owner uuid not null, body text not null);
alter table public.notes owner to api_login;
alter table public.notes enable row level security;
create policy own_rows on public.notes for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
grant select, insert, update, delete on public.notes to authenticated;
insert into public.notes values (1, '${ADMIN.userId}', 'админа'), (2, '${USER.userId}', 'пользователя'), (3, '${USER.userId}', 'ещё пользователя');
`

describe('osp-api: обёртка транзакции — единственный путь к базе', { skip, timeout: 300000 }, () => {
  let pgdb
  let createDb
  let url
  const open = (over = {}) => createDb({ url, max: 1, ...over })
  const state = (tx) => tx.query(`select current_user as usr,
      coalesce(current_setting('request.jwt.claims', true), '') as claims,
      current_setting('statement_timeout') as st, current_setting('transaction_read_only') as ro,
      current_setting('search_path') as sp, pg_backend_pid() as pid`).then((r) => r.rows[0])

  before(async () => {
    ;({ createDb } = await import(path.join(SERVER, 'src', 'lib', 'db.js')))
    pgdb = new TestDatabase()
    pgdb.start()
    pgdb.exec(SETUP)
    url = `postgres://api_login:api-test@127.0.0.1:${pgdb.port}/psdc_test`
  })
  after(() => pgdb?.stop())

  it('read — только чтение: запись отклоняет сама база, данные не меняются', async () => {
    const db = open()
    try {
      assert.equal((await db.read(null, state)).ro, 'on')
      await assert.rejects(db.read(null, (tx) => tx.query('insert into public.notes values (9, $1, $2)', [ADMIN.userId, 'x'])),
        (e) => e.code === '25006')
      await assert.rejects(db.read(null, (tx) => tx.query('delete from public.notes')), (e) => e.code === '25006')
      assert.equal((await db.read(null, (tx) => tx.query('select count(*)::int as n from public.notes'))).rows[0].n, 3)
      assert.equal((await db.write(null, state)).ro, 'off')
    } finally { await db.close() }
  })

  it('write — всё или ничего: ошибка в середине откатывает уже сделанное, подключение остаётся рабочим', async () => {
    const db = open()
    try {
      await assert.rejects(db.write(null, async (tx) => {
        await tx.query('insert into public.notes values (10, $1, $2)', [ADMIN.userId, 'первая'])
        await tx.query('insert into public.notes values (10, $1, $2)', [ADMIN.userId, 'дубль'])  // 23505
      }), (e) => e.code === '23505')
      await assert.rejects(db.write(null, async (tx) => {
        await tx.query('insert into public.notes values (11, $1, $2)', [ADMIN.userId, 'запись'])
        throw new Error('сбой в коде операции')
      }), /сбой в коде операции/)
      const ids = (await db.read(null, (tx) => tx.query('select id from public.notes order by id'))).rows.map((r) => r.id)
      assert.deepEqual(ids, [1, 2, 3], 'ни одна строка из прерванных операций не осталась')
      await db.write(null, (tx) => tx.query('insert into public.notes values (12, $1, $2)', [ADMIN.userId, 'успех']))
      assert.equal((await db.read(null, (tx) => tx.query('select count(*)::int as n from public.notes where id = 12'))).rows[0].n, 1)
      await db.write(null, (tx) => tx.query('delete from public.notes where id = 12'))
      assert.deepEqual(db.stats(), { max: 1, total: 1, idle: 1, waiting: 0 })
    } finally { await db.close() }
  })

  it('«кто вошёл», роль и таймауты не переходят к следующему запросу на том же подключении', async () => {
    const db = open({ secondLockRole: 'authenticated', statementTimeoutMs: 4321 })
    try {
      const a = await db.read(ADMIN, state)
      assert.equal(a.usr, 'authenticated')
      assert.deepEqual(JSON.parse(a.claims), { sub: ADMIN.userId, role: 'authenticated', email: ADMIN.email }, 'в базу уходит только собранный сервером контекст')
      assert.equal(a.st, '4321ms')
      // Следующий запрос — без пользователя, на том же подключении (пул из одного).
      const b = await db.read(null, state)
      assert.equal(b.pid, a.pid, 'то же подключение')
      assert.equal(b.usr, 'api_login', 'роль пользователя не осталась')
      assert.equal(b.claims, '', '«кто вошёл» не остался')
      // И после сбоя посреди операции пользователя — тоже.
      await assert.rejects(db.write(ADMIN, (tx) => tx.query('select 1/0')), (e) => e.code === '22012')
      const c = await db.read(null, state)
      assert.equal(c.pid, a.pid)
      assert.equal(c.usr, 'api_login')
      assert.equal(c.claims, '')
      assert.equal(c.sp, a.sp, 'search_path прежний')
      // Другой пользователь на том же подключении видит себя, а не предыдущего.
      assert.equal(JSON.parse((await db.read(USER, state)).claims).sub, USER.userId)
    } finally { await db.close() }
  })

  it('второй замок: под ролью пользователя действуют правила по строкам; служебная операция идёт под учёткой подключения', async () => {
    const locked = open({ secondLockRole: 'authenticated' })
    const plain = open()
    const ids = (db, who) => db.read(who, (tx) => tx.query('select id from public.notes order by id')).then((r) => r.rows.map((x) => x.id))
    try {
      assert.deepEqual(await ids(locked, ADMIN), [1], 'вошедший видит только свои строки')
      assert.deepEqual(await ids(locked, USER), [2, 3])
      // Чужую строку не изменить и не присвоить себе чужое авторство — отказывает правило базы.
      assert.equal((await locked.write(USER, (tx) => tx.query("update public.notes set body = 'взлом' where id = 1"))).rowCount, 0)
      await assert.rejects(locked.write(USER, (tx) => tx.query('insert into public.notes values (20, $1, $2)', [ADMIN.userId, 'от чужого имени'])),
        (e) => e.code === '42501')
      // Без второго замка (как будет в базе Яндекса) учётка-владелец видит всё: делить обязан код операции.
      assert.deepEqual(await ids(plain, ADMIN), [1, 2, 3])
      assert.deepEqual(await ids(locked, null), [1, 2, 3], 'служебная операция — под учёткой подключения')
    } finally { await locked.close(); await plain.close() }
  })

  it('запрос — одна параметризованная команда; вход без идентификатора отклоняется до базы', async () => {
    const db = open()
    try {
      await assert.rejects(db.read(null, (tx) => tx.query('select 1; select 2')), /multiple commands|cannot insert multiple/)
      await assert.rejects(db.write(null, (tx) => tx.query("insert into public.notes values (30, $1, 'a'); delete from public.notes", [ADMIN.userId])),
        /multiple commands|cannot insert multiple/)
      await assert.rejects(db.read(null, (tx) => tx.query({ text: 'select 1' })), TypeError)
      await assert.rejects(db.read(null, (tx) => tx.query('select $1::int', 5)), TypeError)
      await assert.rejects(db.read({ userId: "1' or '1'='1" }, state), TypeError)
      await assert.rejects(db.read({ email: 'x@example.ru' }, state), TypeError)
      // Значение с кавычками уходит параметром и остаётся значением.
      const tricky = "'; drop table public.notes; --"
      assert.equal((await db.read(null, (tx) => tx.query('select $1::text as v', [tricky]))).rows[0].v, tricky)
      assert.equal((await db.read(null, (tx) => tx.query('select count(*)::int as n from public.notes'))).rows[0].n, 3)
    } finally { await db.close() }
  })

  it('сбои подключения: таймаут запроса и убитое подключение не оставляют пул в плохом состоянии', async () => {
    const db = open({ statementTimeoutMs: 300 })
    try {
      await assert.rejects(db.read(null, (tx) => tx.query('select pg_sleep(3)')), (e) => e.code === '57014')
      const first = await db.read(null, state)
      assert.equal(first.usr, 'api_login', 'после таймаута подключение рабочее')
      // Подключение обрывают со стороны сервера посреди операции: ROLLBACK не проходит —
      // подключение уничтожается, следующий запрос получает новое.
      await assert.rejects(db.write(null, async (tx) => {
        await tx.query('insert into public.notes values (40, $1, $2)', [ADMIN.userId, 'не должна остаться'])
        pgdb.exec(`select pg_terminate_backend(${first.pid});`)
        await tx.query('select 1')
      }))
      const next = await db.read(null, state)
      assert.notEqual(next.pid, first.pid, 'испорченное подключение в пул не вернулось')
      assert.equal((await db.read(null, (tx) => tx.query('select count(*)::int as n from public.notes where id = 40'))).rows[0].n, 0)
      assert.equal(db.stats().total, 1)
    } finally { await db.close() }
  })

  it('молчащий сокет закрывается сам и не занимает слот пула', async () => {
    // statement_timeout длинный, поэтому отмену делает сторож, а не сервер: так ведёт себя
    // оборванный сокет, до которого серверная отмена не доходит.
    const db = open({ max: 1, queryWatchdogMs: 400, statementTimeoutMs: 60_000 })
    try {
      const started = Date.now()
      await assert.rejects(db.read(null, (tx) => tx.query('select pg_sleep(5)')))
      assert.ok(Date.now() - started < 2_500, 'ожидание оборвано сторожем')
      assert.equal((await db.read(null, (tx) => tx.query('select 1 as n'))).rows[0].n, 1)
    } finally { await db.close() }
  })

  it('подключений не больше лимита: лишние запросы ждут очереди и все выполняются', async () => {
    const db = open({ max: 2 })
    try {
      let peak = 0
      const jobs = Array.from({ length: 8 }, (_, i) => db.read(null, async (tx) => {
        peak = Math.max(peak, db.stats().total)
        await tx.query('select pg_sleep(0.05)')
        return i
      }))
      assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4, 5, 6, 7])
      assert.ok(peak <= 2, `открыто подключений: ${peak}`)
      assert.ok(db.stats().total <= 2)
    } finally { await db.close() }
  })
  it('абсолютный срок включает очередь pool; поздно выданное соединение не начинает транзакцию', async () => {
    const db = open({ max: 1, connectionTimeoutMs: 2000 })
    let entered, release, ran = false
    const held = new Promise(resolve => { entered = resolve }), hold = new Promise(resolve => { release = resolve })
    const owner = db.read(null, async () => { entered(); await hold })
    try {
      await held
      const begin = performance.now()
      await assert.rejects(db.write(null, async tx => { ran = true; await tx.query("insert into notes values(90,$1,'поздно')", [ADMIN.userId]) },
        { deadlineAt: begin + 80 }), { code: 'OSP_DB_DEADLINE' })
      assert.ok(performance.now() - begin < 600, 'не ждём штатный pool timeout')
      assert.equal(ran, false)
      release(); await owner
      assert.equal((await db.read(null, tx => tx.query('select count(*)::int as n from notes where id=90'))).rows[0].n, 0)
      assert.equal(ran, false)
    } finally { release(); await owner.catch(() => {}); await db.close() }
  })
  it('абсолютный срок включает ожидание блокировки, откат и последующие команды', async () => {
    const db = open({ max: 2, statementTimeoutMs: 15_000, lockTimeoutMs: 5000 })
    let entered, release
    const held = new Promise(resolve => { entered = resolve }), hold = new Promise(resolve => { release = resolve })
    const owner = db.write(null, async tx => { await tx.query('select id from notes where id=1 for update'); entered(); await hold })
    try {
      await held
      const begin = performance.now()
      await assert.rejects(db.write(null, async tx => {
        await tx.query("insert into notes values(91,$1,'откат')", [ADMIN.userId])
        await tx.query("update notes set body='не записать' where id=1")
      }, { deadlineAt: begin + 100 }), err => ['OSP_DB_DEADLINE','55P03','57014'].includes(err.code))
      assert.ok(performance.now() - begin < 700)
      release(); await owner
      assert.equal((await db.read(null, tx => tx.query('select count(*)::int as n from notes where id=91'))).rows[0].n, 0)
      assert.equal((await db.read(null, tx => tx.query('select body from notes where id=1'))).rows[0].body, 'админа')
      const deadlineAt = performance.now() + 150
      await db.read(null, tx => tx.query('select pg_sleep(0.09)'), { deadlineAt })
      await assert.rejects(db.write(null, async tx => {
        await tx.query('select pg_sleep(0.09)')
        await tx.query("insert into notes values(92,$1,'поздно')", [ADMIN.userId])
      }, { deadlineAt }), err => ['OSP_DB_DEADLINE','57014'].includes(err.code))
      assert.equal((await db.read(null, tx => tx.query('select count(*)::int as n from notes where id=92'))).rows[0].n, 0)
    } finally { release(); await owner.catch(() => {}); await db.close() }
  })
  it('срок/отмена в callback и барьер перед COMMIT не оставляют поздних записей', async () => {
    const db = open()
    let entered, release
    const held = new Promise(resolve => { entered = resolve }), hold = new Promise(resolve => { release = resolve })
    const controller = new AbortController()
    let lateQuery = false
    const pending = db.write(null, async tx => {
      await tx.query("insert into notes values(93,$1,'откат')", [ADMIN.userId]); entered(); await hold
      try { await tx.query("insert into notes values(94,$1,'поздно')", [ADMIN.userId]); lateQuery = true } catch { /* отмена */ }
    }, { deadlineAt: performance.now()+1000, signal: controller.signal })
    try {
      await held; const refused = assert.rejects(pending, { code: 'OSP_DB_CANCELLED' }); controller.abort(); await refused
      release(); await new Promise(resolve => setImmediate(resolve))
      assert.equal(lateQuery, false)
      let allowed = true
      await assert.rejects(db.write(null, async tx => {
        await tx.query("insert into notes values(95,$1,'откат')", [ADMIN.userId]); allowed = false
      }, { deadlineAt: performance.now()+1000, canStart: () => allowed }), { code: 'OSP_DB_CANCELLED' })
      assert.equal((await db.read(null, tx => tx.query('select count(*)::int as n from notes where id between 93 and 95'))).rows[0].n, 0)
    } finally { release(); await pending.catch(() => {}); await db.close() }
  })
  it('абсолютный срок ограничивает recovery probe раньше его штатного тайм-аута', async () => {
    const db = open({ connectionTimeoutMs: 1000, recoveryProbe: () => new Promise(() => {}) })
    try {
      const begin = performance.now()
      await assert.rejects(db.read(null, () => assert.fail('нельзя начинать транзакцию'), { deadlineAt: begin + 90 }), { code: 'OSP_DB_DEADLINE' })
      assert.ok(performance.now() - begin < 600)
    } finally { await db.close() }
  })
  it('COMMIT: явный SQLSTATE не является неопределённым, потеря ACK после отправки COMMIT помечается отдельно', async () => {
    pgdb.exec(`create table public.commit_probe(id int unique deferrable initially deferred);
      alter table public.commit_probe owner to api_login;
      create function public.commit_probe_delay() returns trigger language plpgsql as $$ begin
        if new.id=42 then perform pg_sleep(0.5); end if;
        if new.id=43 then raise exception using errcode='40003',message='Синтетический unknown'; end if;
        return new; end $$;
      create constraint trigger commit_probe_delay after insert on public.commit_probe deferrable initially deferred
        for each row execute function public.commit_probe_delay();`)
    const db=open()
    try {
      await assert.rejects(db.write(null,async tx=>{
        await tx.query('insert into commit_probe values (1),(1)')
      },{deadlineAt:performance.now()+1000,reportCommitUncertain:true}),{code:'23505'})
      assert.equal((await db.read(null,tx=>tx.query('select count(*)::int n from commit_probe'))).rows[0].n,0)
      await assert.rejects(db.write(null,tx=>tx.query('insert into commit_probe values (43)'),
        {deadlineAt:performance.now()+1000,reportCommitUncertain:true}),{code:'OSP_DB_COMMIT_UNCERTAIN'})
      // Срок прерывает именно COMMIT, где выполняется deferred trigger,
      // а не callback с INSERT. Исход неизвестен вызывающему до повтора.
      await assert.rejects(db.write(null,async tx=>{
        await tx.query('insert into commit_probe values (42)')
        // Только тест: не дать серверному statement_timeout превратить потерю
        // ACK в явный SQLSTATE раньше дедлайна клиента.
        await tx.query("select set_config('statement_timeout','0',true)")
      },{deadlineAt:performance.now()+100,reportCommitUncertain:true}),{code:'OSP_DB_COMMIT_UNCERTAIN'})
    } finally {await db.close()}
  })
  it('COMMIT: неизвестные системные и TLS ошибки после отправки не являются доказательством отката', async t => {
    const {default: pg}=await import(path.join(SERVER,'node_modules','pg','esm','index.mjs'))
    const db=open(),original=pg.Client.prototype.query
    let simulated=null,dispatched=0
    // Реальный COMMIT на временном PG успешно завершён. Моделируется лишь
    // потеря его ответа между драйвером и обёрткой транзакции.
    const probe=t.mock.method(pg.Client.prototype,'query',async function(query,...args){
      const result=await original.call(this,query,...args)
      if(query==='COMMIT'&&simulated){dispatched++;throw simulated}
      return result
    })
    try {
      const fatal=Object.assign(new pg.DatabaseError('Синтетический FATAL',0,'error'),{severity:'FATAL',code:'23505'})
      for(const [i,err] of [
        Object.assign(new Error('Синтетический TLS'),{code:'ERR_SSL_UNEXPECTED_EOF_WHILE_READING'}),
        Object.assign(new Error('Синтетическая ошибка ОС'),{code:'EDQUOT'}),
        Object.assign(new Error('Синтетическая ошибка ОС'),{code:'ENOSR'}),
        fatal,
      ].entries()){
        simulated=err
        await assert.rejects(db.write(null,tx=>tx.query('insert into notes values($1,$2,$3)',[110+i,ADMIN.userId,'записано']),
          {deadlineAt:performance.now()+1000,reportCommitUncertain:true}),{code:'OSP_DB_COMMIT_UNCERTAIN'})
        simulated=null
        assert.equal((await db.read(null,tx=>tx.query('select count(*)::int n from notes where id=$1',[110+i]))).rows[0].n,1)
      }
      assert.equal(dispatched,4)
      // Подтверждённый тег ROLLBACK не маскируется под успешный результат
      // и не требует неопределённого HTTP-исхода.
      await assert.rejects(db.write(null,async tx=>{
        await tx.query('insert into notes values($1,$2,$3)',[120,ADMIN.userId,'откат'])
        await assert.rejects(tx.query('insert into notes values($1,$2,$3)',[120,ADMIN.userId,'дубль']),{code:'23505'})
      },{deadlineAt:performance.now()+1000,reportCommitUncertain:true}),{code:'OSP_DB_COMMIT_NOT_CONFIRMED'})
      assert.equal((await db.read(null,tx=>tx.query('select count(*)::int n from notes where id=120'))).rows[0].n,0)
    } finally {probe.mock.restore();await db.close()}
  })
  it('onOutstanding удерживает реальное завершение отсоединённого callback после срока', async () => {
    const db=open();let enter,release,settlement,late=false,done=false
    const entered=new Promise(r=>{enter=r}),hold=new Promise(r=>{release=r})
    const pending=db.write(null,async tx=>{
      await tx.query("insert into notes values(96,$1,'откат')",[ADMIN.userId]);enter();await hold
      try{await tx.query("insert into notes values(97,$1,'поздно')",[ADMIN.userId]);late=true}catch{/* срок */}
      done=true
    },{deadlineAt:performance.now()+100,onOutstanding:promise=>{settlement=promise}})
    try {
      await entered;await assert.rejects(pending,{code:'OSP_DB_DEADLINE'})
      assert.ok(settlement instanceof Promise);assert.equal(done,false)
      release();await settlement
      assert.equal(done,true);assert.equal(late,false)
      assert.equal((await db.read(null,tx=>tx.query('select count(*)::int n from notes where id in (96,97)'))).rows[0].n,0)
    } finally {release();await pending.catch(()=>{});await settlement;await db.close()}
  })

  it('запись на реплике (25006) уничтожает соединение: следующая транзакция проходит на новом', async () => {
    const db = open({ max: 1 })
    try {
      await db.write(null, async (tx) => {
        await tx.query('set default_transaction_read_only = on')
        await tx.query('create temp table osp_poison (n int)')
      })
      await assert.rejects(
        db.write(null, (tx) => tx.query('insert into public.notes values (80, $1, $2)', [ADMIN.userId, 'реплика'])),
        (e) => e.code === '25006')
      await db.write(null, (tx) => tx.query('insert into public.notes values (81, $1, $2)', [ADMIN.userId, 'мастер']))
      const row = await db.read(null, (tx) => tx.query("select to_regclass('osp_poison') is not null as old, (select count(*)::int from public.notes where id = 81) as n"))
      assert.equal(row.rows[0].old, false)
      assert.equal(row.rows[0].n, 1)
    } finally { await db.close() }
  })

  it('после ошибки «не мастер» остальные соединения пула при выдаче закрываются', async () => {
    const db = open({ max: 2 })
    let releaseHold
    const gate = new Promise((resolve) => { releaseHold = resolve })
    const ready = []
    const grab = () => db.write(null, async (tx) => {
      await tx.query('create temp table osp_mark (n int)')
      ready.push(1)
      await gate
    })
    try {
      const pending = Promise.all([grab(), grab()])
      await new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          if (ready.length >= 2) { clearInterval(timer); resolve() }
        }, 15)
        setTimeout(() => { clearInterval(timer); reject(new Error('пул не открыл два соединения')) }, 5000)
      })
      releaseHold()
      await pending
      await db.write(null, (tx) => tx.query('set default_transaction_read_only = on'))
      await assert.rejects(
        db.write(null, (tx) => tx.query('insert into public.notes values (82, $1, $2)', [ADMIN.userId, 'реплика'])),
        (e) => e.code === '25006')
      for (let i = 0; i < 2; i++) {
        const row = await db.read(null, (tx) => tx.query("select to_regclass('osp_mark') is not null as old"))
        assert.equal(row.rows[0].old, false)
      }
    } finally { await db.close() }
  })

  it('реплика на проверке нового соединения в работу не берётся', async () => {
    let probes = 0
    const rejectBoth = open({ max: 1, recoveryProbe: async () => { probes += 1; return true } })
    try {
      await assert.rejects(rejectBoth.read(null, (tx) => tx.query('select 1')), (e) => e.code === 'OSP_UNAVAILABLE')
      assert.equal(probes, 2)
    } finally { await rejectBoth.close() }
    probes = 0
    const secondOk = open({ max: 1, recoveryProbe: async () => { probes += 1; return probes === 1 } })
    try {
      const row = await secondOk.read(null, (tx) => tx.query('select 1 as n'))
      assert.equal(row.rows[0].n, 1)
      assert.equal(probes, 2)
      assert.equal(secondOk.recovery(), false)
    } finally { await secondOk.close() }
  })

  it('зависшая проверка нового соединения закрывает его и отвечает 503', async () => {
    const db = open({ max: 1, connectionTimeoutMs: 200, recoveryProbe: () => new Promise(() => {}) })
    try {
      const started = Date.now()
      await assert.rejects(db.read(null, (tx) => tx.query('select 1')), (e) => e.code === 'OSP_UNAVAILABLE')
      const spent = Date.now() - started
      assert.ok(spent < 1500, `ответ за ${spent} мс`)
      assert.equal(db.stats().waiting, 0)
      assert.equal(db.stats().total, 0)
    } finally { await db.close() }
  })

  it('без строки подключения и с недопустимым именем роли обёртка не создаётся', () => {
    assert.throws(() => createDb({}), /не задана строка подключения/)
    assert.throws(() => createDb({ url, secondLockRole: 'authenticated; drop' }), /недопустимое имя роли/)
  })
})
