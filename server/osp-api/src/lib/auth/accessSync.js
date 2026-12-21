// Сверка группы доступа СУ-10 (osp-access) с заявками и связями портала — так заявка появляется у администратора ОСП
// сразу после выдачи доступа на auth.su10.ru/manage, а отзыв доступа закрывает сессии и у тех, кто сейчас ничего не делает.
// Работает только в режиме keycloak и только при настроенном служебном клиенте (KC_ADMIN_*).
//
// По каждому включённому участнику: связь есть — ничего; окно переключения (OIDC_LINK_BY_EMAIL) — привязка по почте, как при
// входе; заявка «ждёт» — освежить почту и ФИО; отклонённую и разобранную — не трогать; заявки нет — создать (origin kc_sync).
// После полного успешного чтения группы, и только тогда:
//   • чистка — заявки kc_sync без входов, чьих участников больше нет в группе (выдали и сразу отозвали). Заявки от входа и
//     заявки с входами не удаляются никогда;
//   • быстрый отзыв — у связанных учёток не из группы закрывается допуск СУ-10 (accessGrants.revokeGrantTx: новый идентификатор,
//     причина, отзыв сессий СУ-10) — у ВСЕХ, а не только у тех, у кого сейчас есть сессии: допуск нужен воркеру импорта, а задание
//     живёт дольше сессии. Связь остаётся: вернут доступ — войдут, и вход восстановит допуск. Уже закрытый допуск подтверждается
//     заново (отметка отзыва сдвигается: вход, начатый раньше этой сверки, не восстановит допуск после более нового отказа).
//
// Предохранитель: ошибка или сбой на стороне СУ-10 не должны массово выгнать людей и стереть заявки. Ни отзыва, ни чистки
// (новые заявки и обновление почты — можно), если: отзыв (учётки не из группы с живой сессией СУ-10 — как до допусков) больше
// max(10, 20 % связанных); чистка больше max(10, 20 % заявок
// kc_sync); участников стало меньше на 30 % и больше против прошлой успешной сверки (от 10 участников); пришла пустая группа
// после непустой. Принять новое состояние — scripts/deploy-server.sh identity sync --force.
// Закрытие допусков у связей БЕЗ живых сессий (после миграции 20270402 у всех прежних связей допуск действует, и давно ушедшие
// из группы дали бы сразу сотни закрытий) — под отдельным предохранителем (grantsBreaker): больше max(10, 20 % связанных) —
// закрытие допусков задерживается (событие sso.sync.grants_held и предупреждение в журнале), а отзыв сессий и остальное идут как
// раньше. Принять — identity sync --force, как и для остального.
//
// Одна сверка на все экземпляры службы — аренда в osp_auth.meta (пулер базы в режиме транзакций: блокировка на подключение
// здесь не держится). Группа читается вне транзакции, запись — одной короткой транзакцией.
import { randomUUID } from 'node:crypto'
import { normEmail } from './identity.js'
import { fullNameOf } from './oidc.js'
import { createAccessGrants } from './accessGrants.js'

export const SYNC_DEFAULTS = { throttleMs: 15_000, leaseMs: 120_000, startDelayMs: 5_000 }
const LEASE_KEY = 'kc_sync_lease'
const STATE_KEY = 'kc_sync_state'

export function breakerReasons({ prevMembers, members, links, revoke, kcSyncRequests, withdraw }) {
  const reasons = []
  if (prevMembers > 0 && members === 0) reasons.push('empty')
  if (prevMembers >= 10 && members < prevMembers * 0.7) reasons.push('drop')
  if (revoke > Math.max(10, links * 0.2)) reasons.push('revoke')
  if (withdraw > Math.max(10, kcSyncRequests * 0.2)) reasons.push('withdraw')
  return reasons
}

// Допуски без сессий: слишком много закрытий за раз — подозрение на сбой СУ-10 (или первая сверка после миграции допусков).
export const grantsBreaker = ({ pending, links }) => pending > Math.max(10, links * 0.2)

export function createAccessSync({ db, kcAdmin, identity, sessions, issuer, linkByEmail = false, orgs = null, log = null, now = Date.now,
  owner = randomUUID(), options = {} }) {
  const o = { ...SYNC_DEFAULTS, ...options }
  const grants = createAccessGrants({ sessions })
  let running = null
  let last = null // { at, result }

  const event = (tx, kind, detail) => tx.query('insert into osp_auth.events (user_id, kind, detail) values (null, $1, $2)', [kind, JSON.stringify(detail)])

  // Срок аренды — по часам базы (экземпляры службы сравнивают его с now() той же базы).
  async function takeLease() {
    return db.write(null, async (tx) => {
      await tx.mark('auth')
      const r = await tx.query(`insert into osp_auth.meta (key, value, updated_at)
          values ($1, json_build_object('owner', $2::text, 'until', now() + make_interval(secs => $3))::text, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()
          where (osp_auth.meta.value::jsonb ->> 'until')::timestamptz < now() or osp_auth.meta.value::jsonb ->> 'owner' = $2
        returning key`, [LEASE_KEY, owner, o.leaseMs / 1000])
      return r.rows.length > 0
    })
  }

  const releaseLease = () => db.write(null, async (tx) => {
    await tx.mark('auth')
    await tx.query(`delete from osp_auth.meta where key = $1 and value::jsonb ->> 'owner' = $2`, [LEASE_KEY, owner])
  }).catch((err) => log?.warn({ code: err?.code }, 'kc sync lease release'))

  async function apply(members, force) {
    const enabled = members.filter((m) => m.enabled)
    const enabledIds = new Set(enabled.map((m) => m.id))
    return db.write(null, async (tx) => {
      await tx.mark('auth')
      // Колонки допуска — через to_jsonb строки: у базы без миграции 20270402 (образ выложен раньше migrate или миграцию откатили) запрос не
      // падает, а отдаёт признак «колонок нет» (accessGrants.js, «Деградация»): сверка работает как до этапа 3 — отзывает только сессии.
      const linkRows = (await tx.query(`select subject, user_id, (to_jsonb(l) ? 'access_revoked_at') as has_grant,
          (to_jsonb(l) ->> 'access_revoked_at')::timestamptz as access_revoked_at
        from osp_auth.identity_links l where issuer = $1`, [issuer])).rows
      const legacy = linkRows.some((r) => r.has_grant !== true)
      const links = new Map(linkRows.map((r) => [String(r.subject).toLowerCase(), r.user_id]))
      const grantOpen = new Set(linkRows.filter((r) => r.has_grant === true && r.access_revoked_at === null).map((r) => String(r.subject).toLowerCase()))
      const requests = new Map((await tx.query(`select id, subject, status, origin, email, full_name, first_seen_at
        from osp_auth.identity_requests where issuer = $1`, [issuer])).rows.map((r) => [String(r.subject).toLowerCase(), r]))
      const stateRow = (await tx.query('select value from osp_auth.meta where key = $1', [STATE_KEY])).rows[0]
      let prevMembers = 0
      try { prevMembers = Number(JSON.parse(stateRow?.value || '{}').members) || 0 } catch { prevMembers = 0 }

      const out = { created: 0, linked: 0, updated: 0, withdrawn: 0, revoked: 0, grantsClosed: 0, grantsPending: 0, grantsHeld: false, members: enabled.length, held: false, reasons: [] }
      for (const m of enabled) {
        if (links.has(m.id)) continue
        const email = normEmail(m.email)
        const fullName = fullNameOf({ family_name: m.lastName, given_name: m.firstName })
        if (linkByEmail) {
          const r = await identity.linkByEmailTx(tx, { subject: m.id, email, via: 'kc_sync' })
          await tx.mark('auth')
          if (r?.userId) { out.linked++; links.set(m.id, r.userId); continue }
        }
        const q = requests.get(m.id)
        if (q) {
          if (q.status === 'pending' && (q.email !== email || (fullName && q.full_name !== fullName))) {
            await tx.query('update osp_auth.identity_requests set email = $2, full_name = coalesce($3, full_name) where id = $1', [q.id, email, fullName])
            out.updated++
          }
          continue
        }
        const ins = await tx.query(`insert into osp_auth.identity_requests (issuer, subject, email, full_name, origin)
          values ($1, $2, $3, $4, 'kc_sync') on conflict (issuer, subject) do nothing returning id`, [issuer, m.id, email, fullName])
        if (ins.rows.length) {
          out.created++
          await event(tx, 'sso.request.create', { origin: 'kc_sync' })
        }
      }

      const withdrawIds = [...requests.values()]
        .filter((q) => q.status === 'pending' && q.origin === 'kc_sync' && !q.first_seen_at && !enabledIds.has(String(q.subject).toLowerCase()))
        .map((q) => q.id)
      const kcSyncRequests = [...requests.values()].filter((q) => q.status === 'pending' && q.origin === 'kc_sync' && !q.first_seen_at).length
      const gone = [...links.entries()].filter(([subject]) => !enabledIds.has(subject)) // [[subject, userId], …]
      const goneUsers = gone.map(([, userId]) => userId)
      await tx.mark('internal')
      const withSessions = new Set(goneUsers.length
        ? (await tx.query(`select distinct user_id from osp_session.sessions where auth_source = 'keycloak' and revoked_at is null
            and user_id = any($1::uuid[])`, [goneUsers])).rows.map((r) => r.user_id)
        : [])
      // Отзыв сессий — как до допусков: учётки не из группы с живой сессией СУ-10 (их число — прежний предохранитель).
      out.reasons = breakerReasons({ prevMembers, members: enabled.length, links: links.size, revoke: withSessions.size, kcSyncRequests, withdraw: withdrawIds.length })
      out.held = !force && out.reasons.length > 0
      // Допуски — по подпорядку: с живой сессией (закрываются вместе с сессией), уже закрытые (подтверждаются заново — отметка
      // сдвигается), действующие без сессий (свой предохранитель: их может оказаться сразу много).
      const bySubject = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
      const withSession = gone.filter(([, userId]) => withSessions.has(userId))
      // Без колонок допуска закрывать нечего: ни «уже закрытых», ни «действующих без сессий» нет (только сессии, как прежде).
      const alreadyClosed = legacy ? [] : gone.filter(([subject, userId]) => !grantOpen.has(subject) && !withSessions.has(userId))
      const grantOnly = legacy ? [] : gone.filter(([subject, userId]) => grantOpen.has(subject) && !withSessions.has(userId))
      out.grantsPending = grantOnly.length
      out.grantsHeld = !out.held && !force && grantsBreaker({ pending: grantOnly.length, links: links.size })

      if (!out.held) {
        // Каждый допуск — своей блокировкой связи (порядок по subject, чтобы не мешать друг другу); вход и перепроверка берут
        // только одну связь, поэтому взаимоблокировки нет (порядок блокировок — src/lib/auth/accessGrants.js).
        const todo = [...withSession, ...alreadyClosed, ...(out.grantsHeld ? [] : grantOnly)].sort(bySubject)
        for (const [subject] of todo) {
          const r = await grants.revokeGrantTx(tx, issuer, subject, 'sso_access_revoked')
          if (!r) continue
          if (r.sessions) out.revoked++
          if (r.changed) out.grantsClosed++
        }
        if (out.grantsHeld) {
          await tx.mark('auth')
          await event(tx, 'sso.sync.grants_held', { pending: grantOnly.length, links: links.size, limit: Math.max(10, links.size * 0.2) })
        }
        await tx.mark('auth')
        if (withdrawIds.length) {
          const del = await tx.query(`delete from osp_auth.identity_requests where id = any($1::uuid[]) and status = 'pending'
            and origin = 'kc_sync' and first_seen_at is null`, [withdrawIds])
          out.withdrawn = del.rowCount
          if (out.withdrawn) await event(tx, 'sso.request.withdraw', { count: out.withdrawn })
        }
        await tx.query(`insert into osp_auth.meta (key, value, updated_at) values ($1, $2, now())
          on conflict (key) do update set value = excluded.value, updated_at = now()`, [STATE_KEY, JSON.stringify({ at: new Date(now()).toISOString(), members: enabled.length })])
      }
      await tx.mark('auth')
      await event(tx, 'sso.sync', { ...out, force: Boolean(force) })
      return out
    })
  }

  // Одна сверка: группа (вне транзакции) → запись. → итог | { busy: true } (идёт в другом экземпляре)
  async function once({ force = false } = {}) {
    if (!(await takeLease())) return { busy: true }
    try {
      const members = await kcAdmin.groupMembers()
      const result = await apply(members, force)
      log?.info({ ...result }, 'kc access sync')
      if (result.grantsHeld) {
        log?.warn({ pending: result.grantsPending }, 'kc access sync: закрытие допусков СУ-10 без сессий задержано предохранителем — identity sync --force')
      }
      // Реестр организаций СУ-10 и организации участников (src/lib/auth/orgs.js): ошибка — сверка организаций пропускается,
      // прежний кэш остаётся, сверка группы не страдает.
      if (orgs) {
        try {
          await orgs.afterSync(members, { held: result.held })
        } catch (err) {
          log?.warn({ code: err?.code, status: err?.status }, 'org sync')
        }
      }
      return result
    } finally {
      await releaseLease()
    }
  }

  // Параллельный вызов ждёт текущий прогон. throttle — частый вызов со страницы получает прошлый итог.
  async function run({ force = false, throttle = false } = {}) {
    if (throttle && !force && last && now() - last.at < o.throttleMs) return { ...last.result, cached: true }
    running ??= once({ force }).then((result) => {
      if (!result.busy) last = { at: now(), result }
      return result
    }).finally(() => { running = null })
    return running
  }

  function start(intervalMs) {
    const tick = () => run().catch((err) => log?.warn({ code: err?.code || err?.name, status: err?.status }, 'kc access sync'))
    const first = setTimeout(tick, o.startDelayMs)
    first.unref?.()
    const timer = setInterval(tick, intervalMs)
    timer.unref?.()
    return () => { clearTimeout(first); clearInterval(timer) }
  }

  return { run, start, owner }
}
