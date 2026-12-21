// Допуск СУ-10 на связи учётки (osp_auth.identity_links.access_grant / access_revoked_at / access_revoked_reason,
// migration/yandex/20270402_identity_access_grants.sql) — единый механизм фиксации отзыва для всех путей.
//
// Зачем. Воркер импорта «Контур.Фокус» применяет задание сотрудника, вошедшего через СУ-10, только пока действует его допуск.
// Прежде отзыв доступа в СУ-10 закрывал только сессии (и только при их наличии), а задание в очереди живёт дольше сессии.
// Теперь у связи есть идентификатор допуска: любой отзыв закрывает допуск и выдаёт НОВЫЙ идентификатор, любое восстановление
// тоже. Задание помнит идентификатор, прочитанный при постановке, и не оживает после возврата доступа.
//
// Допуск — быстрый заслон, а не единственная проверка: воркер перед применением ещё и спрашивает СУ-10 вживую
// (checkSubjectAccess ниже). Заслон закрывает окно, когда живой ответ ещё не получен или СУ-10 недоступен.
//
// ПРАВИЛО ДЛЯ ПОТРЕБИТЕЛЕЙ (маршруты S4, воркер S3). Допуск действует, только когда readGrantTx отдаёт revokedAt === null
// (revokedAt — Date | null, null не подменяется ничем другим). Вход с итогом «late» (отзыв пришёл после начала проверки, restoreGrantTx →
// why: 'late') сессию всё равно выдаёт — вход не менялся, — а допуск остаётся закрытым. Поэтому:
//   • S4 (приём задания) до чтения тела отвечает отказом «войдите заново» (OSP_SSO_REAUTH_REQUIRED), если revokedAt !== null;
//   • S3 (воркер) применяет задание сотрудника, только если revokedAt === null И grant === owner_access_grant задания.
// Следующий вход, начатый после отзыва, допуск восстанавливает (новый идентификатор).
// Запоздалый отказ (S3: проверка начата при одном допуске, ответ «denied» пришёл после нового входа) — revokeGrantTx(…, { expectedGrant }):
// восстановленный допуск он не закрывает (stale: true).
//
// ОТЗЫВ СДВИГАЕТ ОТМЕТКУ. Каждый подтверждённый отказ — и первый, и повторный по уже закрытому допуску — ставит
// access_revoked_at = clock_timestamp() под замком связи (и новый идентификатор; причина остаётся первой). Иначе вход, начатый после первого отзыва и
// ждущий связь, восстановил бы допуск после более нового отказа: отметка отзыва осталась бы старее начала проверки.
//
// Только вход через СУ-10 (AUTH_MODE=keycloak). В режиме входа по паролю (own, both) допуска СУ-10 нет: связей с входом нет,
// сессии парольные, сверка группы и перепроверка не работают — checkSubjectAccess там не применяется (служебного клиента нет или
// он нужен только вкладке «Организации СУ-10»), задания сотрудника по паролю воркер принимает по правилам своего входа.
//
// ПОРЯДОК БЛОКИРОВОК (обязателен для всех путей; иначе вход и отзыв ждут друг друга): строка связи identity_links — первой;
// затем advisory-замок организации (orgs.lockOrgsTx), контрагент, строка роли user_roles и строки прав. Каждый путь отзыва — в
// своей транзакции и берёт связь до остального; revokeGrantTx и restoreGrantTx берут её сами (повторный захват внутри той же
// транзакции — без ожидания), а путь, который до отзыва уже читает роль (orgs.applyTx), берёт связь в самом начале.
// Исключение — реестр организаций (orgs.applyRegistryTx): он берёт замки организаций и закрывает сессии подрядчиков, не
// трогая допуски (подрядчик не импортирует, а воркер проверяет права заново).
//
// Отметка транзакции: функции оставляют 'auth' (как orgs.resolveTx) — вызывающий ставит нужную сам перед своими запросами.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Причина отзыва — короткий код (в журнал и в колонку); CHECK таблицы — 1…100 знаков.
export const REASON_MAX = 100
// Вся служебная проверка (Admin API + база) не дольше этого срока; свой срок есть и у каждого обращения к Admin API (10 с).
export const CHECK_TIMEOUT_MS = 20_000

const LOCKS = { update: ' for update', share: ' for share nowait' }
const event = (tx, userId, kind, detail) =>
  tx.query('insert into osp_auth.events (user_id, kind, detail) values ($1, $2, $3)', [userId, kind, JSON.stringify(detail)])
const norm = (subject) => (UUID.test(String(subject ?? '')) ? String(subject).toLowerCase() : null)

// Допуск связи. lock: null — просто чтение; 'update' — отзыв и восстановление (FOR UPDATE); 'share' — воркер: FOR SHARE NOWAIT,
// занятую отзывом строку не ждёт (ошибка 55P03 — вызывающий откладывает задание). Внутри транзакции вызывающего; блокировки —
// только в db.write (в транзакции только для чтения FOR UPDATE / FOR SHARE запрещены).
// → { userId, grant, revokedAt } | null (связи нет или subject не UUID). revokedAt — Date | null (NULL — допуск действует).
export async function readGrantTx(tx, issuer, subject, { lock = null } = {}) {
  if (lock !== null && !(lock in LOCKS)) throw new TypeError(`accessGrants: неизвестная блокировка ${lock}`)
  const sub = norm(subject)
  if (!sub) return null
  await tx.mark('auth')
  let rows
  try {
    rows = (await tx.query(`select user_id, access_grant, access_revoked_at from osp_auth.identity_links
      where issuer = $1 and subject = $2${lock ? LOCKS[lock] : ''}`, [issuer, sub])).rows
  } catch (err) {
    throw grantsSchemaHint(err)
  }
  const row = rows[0]
  return row ? { userId: row.user_id, grant: row.access_grant, revokedAt: row.access_revoked_at ?? null } : null
}

// Служба выложена раньше миграции 20270402: колонок допуска нет (42703) — вместо «column does not exist» в журнал уходит причина
// и что делать. Код SQLSTATE сохраняется, исходная ошибка — в cause.
export function grantsSchemaHint(err) {
  if (err?.code === '42703' && /access_(grant|revoked)/.test(String(err.message))) {
    return Object.assign(new Error('допуск СУ-10: в базе нет колонок identity_links.access_* — сначала миграция 20270402_identity_access_grants (deploy-server.sh migrate), потом backend'),
      { code: '42703', cause: err })
  }
  return err
}

// Восстановить допуск — только если он закрыт ДО начала успешной проверки (access_revoked_at < checkStartedAt) и, когда
// grantBeforeCheck задан, текущий идентификатор равен прочитанному до проверки. Иначе — ничего (запоздалый ответ: отзыв пришёл
// после начала проверки или допуск успели сменить). Новый идентификатор, отзыв снят. checkStartedAt — Date в часах БАЗЫ (отзыв
// пишется часами базы, clock_timestamp() под блокировкой строки); сравнение — в SQL, с микросекундами.
//   grantBeforeCheck: uuid | null — «до проверки допуск был таким» (null — связи или допуска не было); undefined — не сверять.
//   Вход через СУ-10 его не передаёт: учётка (subject) становится известна только после обмена кода, то есть после проверки.
// → { restored: true, grant } | { restored: false, why: 'no_link' | 'active' | 'late' | 'changed' }
export async function restoreGrantTx(tx, issuer, subject, { checkStartedAt, grantBeforeCheck } = {}) {
  if (!(checkStartedAt instanceof Date) || Number.isNaN(checkStartedAt.getTime())) throw new TypeError('accessGrants: нужна отметка начала проверки')
  const link = await readGrantTx(tx, issuer, subject, { lock: 'update' })
  if (!link) return { restored: false, why: 'no_link' }
  if (link.revokedAt === null) return { restored: false, why: 'active' }
  if (grantBeforeCheck !== undefined && link.grant !== grantBeforeCheck) return { restored: false, why: 'changed' }
  const sub = norm(subject)
  await tx.mark('auth')
  const r = await tx.query(`update osp_auth.identity_links
      set access_grant = gen_random_uuid(), access_revoked_at = null, access_revoked_reason = null
    where issuer = $1 and subject = $2 and access_revoked_at is not null and access_revoked_at < $3::timestamptz
    returning access_grant`, [issuer, sub, checkStartedAt])
  if (!r.rows.length) return { restored: false, why: 'late' }
  await event(tx, link.userId, 'sso.access.restore', {})
  return { restored: true, grant: r.rows[0].access_grant }
}

// Служебная проверка допуска для воркера: Admin API (членство в группе доступа) + правило организации.
// → 'allowed' | 'denied' | 'unavailable'. denied — СУ-10 ответил «нет» (не в группе, учётка отключена, организация не своя без
// исключения); unavailable — ответа нет (служебный клиент не настроен, сбой, срок): решение о человеке не принято, вызывающий
// откладывает задание, а не отклоняет его. Правило организации — то же, что при входе (orgs.verdictTx): сотрудник — своя
// организация или исключение суперадминистратора для той же организации; подрядчик — свой контрагент из связи.
export async function checkSubjectAccess({ db, orgs, kcAdmin = null, issuer, subject, userId, timeoutMs = CHECK_TIMEOUT_MS, log = null }) {
  // Правило организации обязательно: молчаливый пропуск (orgs забыли передать) открыл бы доступ всем из группы. Отключить его
  // можно только явно — orgs: false (режим без таблиц организаций); экземпляр createOrgs(…) без verdictTx — тоже ошибка.
  if (orgs !== false && typeof orgs?.verdictTx !== 'function') throw new TypeError('accessGrants: нужен orgs (createOrgs) или orgs: false')
  if (!kcAdmin || !issuer) return 'unavailable'
  const sub = norm(subject)
  if (!sub || !userId) return 'denied'
  let timer
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('unavailable'), timeoutMs); timer.unref?.() })
  const work = (async () => {
    try {
      if (!(await kcAdmin.hasAccess(sub))) return 'denied'
      if (orgs !== false && await orgs.enabled()) {
        const orgIds = await kcAdmin.userOrgs(sub)
        const verdict = await db.read(null, (tx) => orgs.verdictTx(tx, { userId, subject: sub, orgIds }), { repeatableRead: true })
        if (!verdict.ok) return 'denied'
      }
      return 'allowed'
    } catch (err) {
      // Ответы Admin API и тексты ошибок не журналируются — только код и статус.
      log?.warn({ code: err?.code, status: err?.status }, 'access check')
      return 'unavailable'
    }
  })()
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

// Связанная с сессиями часть механизма: revokeKeycloakInTx чистит и кэш поиска сессий этой службы (отзыв здесь — сразу).
// sessions — createSessions(…). Модули входа создают свой экземпляр из общих sessions: состояния у фабрики нет.
export function createAccessGrants({ sessions = null } = {}) {
  // Закрыть допуск связи (issuer, subject) и отозвать сессии СУ-10 этого пользователя — одной транзакцией вызывающего.
  //   • строка связи — под FOR UPDATE; точка вступления отзыва — коммит этой транзакции;
  //   • каждый вызов — подтверждённый отказ: access_revoked_at = clock_timestamp() (под замком) и новый идентификатор допуска.
  //     Допуск уже закрыт — отметка и идентификатор сдвигаются вперёд (иначе вход, начатый после первого отзыва, восстановил бы
  //     допуск после более нового отказа), а причина остаётся ПЕРВОЙ (она объясняет, почему допуск закрыт; повтор её не затирает);
  //     событие журнала пишется только при переходе «действует → закрыт» (без дублей);
  //   • expectedGrant — идентификатор допуска, прочитанный ДО проверки, на которой основан отказ (воркер: допуск из задания). Допуск
  //     действует, но идентификатор другой, — допуск успели восстановить (новый вход) после начала проверки: запоздалый отказ
  //     восстановленного допуска не закрывает и ничего не меняет (в том числе сессии), результат с stale: true. Закрытый допуск
  //     подтверждается по-прежнему (сдвиг отметки). Не задан — без сверки (сверка группы, перепроверка, организация);
  //   • работает и без активных сессий (сессии при этом отзываются всегда: после «запоздалого» входа сессия могла появиться
  //     при закрытом допуске); связи нет — ничего;
  //   • отметка для сессий — 'internal', на выходе 'auth'.
  // → { userId, changed, sessions } | { userId, changed: false, sessions: 0, stale: true } | null (связи нет). changed — допуск
  //   перешёл из «действует» в «закрыт» этим вызовом; sessions — сколько сессий СУ-10 отозвано.
  async function revokeGrantTx(tx, issuer, subject, reason, { expectedGrant = null } = {}) {
    const link = await readGrantTx(tx, issuer, subject, { lock: 'update' })
    if (!link) return null
    if (expectedGrant !== null && link.revokedAt === null && String(expectedGrant).toLowerCase() !== link.grant) {
      return { userId: link.userId, changed: false, sessions: 0, stale: true }
    }
    // Модуль сессий нужен только отзыву: identity без сессий (межсистемный запрос userBySubject) создаётся и так.
    if (!sessions?.revokeKeycloakInTx) throw new TypeError('accessGrants: для отзыва нужен модуль сессий')
    const why = String(reason || 'revoked').slice(0, REASON_MAX)
    const changed = link.revokedAt === null
    await tx.query(`update osp_auth.identity_links
        set access_revoked_at = clock_timestamp(), access_grant = gen_random_uuid(),
          access_revoked_reason = case when access_revoked_at is null then $3 else access_revoked_reason end
      where issuer = $1 and subject = $2`, [issuer, norm(subject), why])
    if (changed) await event(tx, link.userId, 'sso.access.revoke', { reason: why })
    await tx.mark('internal')
    const revoked = await sessions.revokeKeycloakInTx(tx, link.userId, why)
    await tx.mark('auth')
    return { userId: link.userId, changed, sessions: revoked }
  }

  return { readGrantTx, revokeGrantTx, restoreGrantTx }
}
