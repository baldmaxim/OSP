// Права объявляются на маршруте, а не в теле обработчика.
//   • Закрыто по умолчанию: маршрут без config.access не регистрируется — сервер не стартует.
//   • Маршруты без входа пользователя — только из утверждённого списка (src/open-routes.js).
//   • Вошедший пользователь: токен → лимит, если объявлен → требование к учётке → схема тела.
//   • Бинарные маршруты (тело — файл, а не JSON) объявляют preBody: все проверки входа (сессия, защита запроса, смена пароля, статус,
//     требование) идут в onRequest, ДО чтения тела: отказавшему запросу память службы под тело не нужна (src/routes/counterpartyFocus.js).
//   • Тело — по схеме zod с явным перечнем полей; лишние поля отбрасываются.
// Право на конкретную запись (чей договор, чей файл) решает обработчик: для него нужны данные записи.
//
// Объявление: app.route({ method, url, config: { access: access.user({...}), body: z.object({...}) }, handler }).
// Обработчик получает request.auth = { supabase, user, who, roleRow }; who = { userId, email } — для
// операций с базой (src/lib/db.js).

// Строка user_roles нужна и требованию, и обработчику — читается один раз.
const ROLE_COLUMNS = 'role, counterparty_id, is_approved, is_blocked, full_name'

// Сотрудник — одобрен, не заблокирован, без организации-контрагента и не с ролью подрядчика (правило
// osp_is_employee из миграции 20261010). Администратор одобрен и без организации.
export function isEmployeeRole(row) {
  return !!row && row.is_approved === true && row.is_blocked !== true && !row.counterparty_id && row.role !== 'contractor'
}

// Требования к учётке вошедшего. Имя требования попадает в снимок прав (tests/osp-api/baseline).
// Второй аргумент — { auth, isSuperadmin(userId) }: требование может быть асинхронным.
export const REQUIREMENTS = {
  // Есть строка ролей, не отклонён и не заблокирован: сотрудник или подрядчик от администратора. Учётке с регистрации
  // таких маршрутов нет (сейчас это файлы): она работает только через шлюз, по своему короткому списку.
  approved: (row) => !!row && row.is_approved !== false && row.is_blocked !== true && row.self_registered !== true,
  employee: isEmployeeRole,
  // Подрядчик с организацией, как бы его ни завели (в том числе с регистрации на сайте). Что ему можно с конкретным файлом — решает база.
  contractor: (row) => !!row && row.is_approved === true && row.is_blocked !== true && !!row.counterparty_id,
  // Вошёл и не заблокирован (заявки может ещё не быть): кто я, смена своего пароля. Одобрение своей сессии
  // проверяет src/lib/principal.js.
  signedIn: (row) => !row || row.is_blocked !== true,
  // Администратор — как is_admin() в базе: одобренный admin или запись в superadmins.
  admin: async (row, { auth, isSuperadmin }) =>
    (!!row && row.role === 'admin' && row.is_approved === true && row.is_blocked !== true)
    || (typeof isSuperadmin === 'function' && await isSuperadmin(auth.user.id)),
  // Юрист (сотрудник с ролью lawyer) или администратор: «ИИ-анализ» заявки ДП/ДС (src/routes/docCheckAi.js).
  lawyerOrAdmin: async (row, ctx) => (isEmployeeRole(row) && row.role === 'lawyer') || REQUIREMENTS.admin(row, ctx),
  // Сотрудник — или суперадминистратор (запись в superadmins) даже без строки в user_roles. Решение владельца
  // 24.11.2026, только для маршрутов сверки с Signal (src/routes/signal.js): в базе public.osp_can начинается с
  // public.is_admin() (учитывает superadmins), охват без строки — «все объекты», так что сервер лишь не отсекает такого
  // вошедшего раньше базы. Заблокированный и подрядчик (организация или роль contractor) не проходят, даже будучи
  // суперадминистратором; остальные маршруты требование не меняет. Строка есть, но это не сотрудник (не одобрена) —
  // суперадминистратору всё равно можно: как is_admin() в базе, одобрение строки он не требует.
  employeeOrSuperadmin: async (row, { auth, isSuperadmin }) => {
    if (isEmployeeRole(row)) return true
    if (typeof isSuperadmin !== 'function') return false
    if (row && (row.is_blocked === true || row.counterparty_id || row.role === 'contractor')) return false
    return Boolean(await isSuperadmin(auth.user.id))
  },
}

export const access = {
  // Без входа. Причина обязательна и должна совпасть с утверждённым списком.
  open: (reason) => ({ kind: 'open', reason }),
  // Межсистемный ключ. check(request, reply) → true либо сам отправил отказ.
  apiKey: ({ reason, check }) => ({ kind: 'apiKey', reason, check }),
  // Вошедший пользователь. require — имя из REQUIREMENTS; deny — текст отказа 403;
  // rate — { limiter: имя лимита, deny: текст 429 }, проверяется до обращения к базе за ролью;
  // allowMustChange — маршрут доступен и тому, кто обязан сменить временный пароль (смена пароля, профиль, выход).
  // preBody — проверки идут в onRequest, до чтения тела (для маршрутов, где тело — большой бинарный файл); тело здесь не JSON, поэтому его
  // форма при входе не проверяется. Результат помечается, preHandler его не повторяет. Только то, что маршрут объявил сам.
  user: ({ require, deny = 'Forbidden', rate = null, allowMustChange = false, preBody = false }) => ({ kind: 'user', require, deny, rate, allowMustChange, preBody: preBody === true }),
}

// HEAD, который Fastify создаёт сам из GET, — тот же маршрут: ключ списка и строка снимка у них общие (GET). HEAD, который маршрут
// объявил сам (method: 'HEAD', exposeHeadRoute: false — свой обработчик, как у GET /api/doc-review/v1/files/:id), — отдельный маршрут:
// своя запись в утверждённом списке (src/open-routes.js) и своя строка снимка прав.
const routeKey = (method, url, own = false) => `${method === 'HEAD' && !own ? 'GET' : method} ${url}`
const ownHead = (method, route) => method === 'HEAD' && route.exposeHeadRoute === false

// Запросы, у которых проверка входа уже пройдена в onRequest (маршруты с preBody): preHandler её не повторяет. Метка живёт в памяти процесса,
// а не в запросе: ни заголовок, ни тело клиента её подделать не могут.
const PRE_BODY_PASSED = new WeakSet()

// userStatus (src/lib/userStatus.js) — статус учётки из своей базы; не задан — строка читается из
// Supabase под токеном пользователя, как раньше.
export function installAccess(app, { authenticate, limiters, openRoutes, userStatus = null, isSuperadmin = null }) {
  const table = []
  const approved = new Map(openRoutes.map((r) => [routeKey(r.method, r.url, r.method === 'HEAD'), r]))
  app.decorate('accessTable', table)
  app.decorateRequest('auth', null)

  app.addHook('onRoute', (route) => {
    const methods = [].concat(route.method)
    const where = `${methods.join(',')} ${route.url}`
    const declared = route.config?.access
    if (!declared || !['open', 'apiKey', 'user'].includes(declared.kind)) {
      throw new Error(`osp-api: у маршрута ${where} не объявлены права — закрыто по умолчанию, маршрут не регистрируется`)
    }
    const schema = route.config.body ?? null
    if (schema && typeof schema.safeParse !== 'function') {
      throw new Error(`osp-api: у маршрута ${where} схема тела — не схема zod`)
    }

    const guards = []
    if (declared.kind === 'user') {
      const requirement = REQUIREMENTS[declared.require]
      if (!requirement) throw new Error(`osp-api: у маршрута ${where} неизвестное требование к учётке: ${declared.require}`)
      if (declared.rate && !limiters[declared.rate.limiter]) {
        throw new Error(`osp-api: у маршрута ${where} неизвестный лимит: ${declared.rate.limiter}`)
      }
      const userGuard = async (request, reply) => {
        const auth = await authenticate(request, reply, { preBody: declared.preBody === true })
        if (!auth) return reply
        // Временный пароль: до смены доступны только смена пароля, профиль и выход.
        if (auth.session?.mustChange && !declared.allowMustChange) {
          return reply.code(403).send({ error: 'Смените временный пароль', code: 'OSP_PASSWORD_CHANGE_REQUIRED' })
        }
        if (declared.rate && !limiters[declared.rate.limiter].take(auth.user.id)) {
          return reply.code(429).send({ error: declared.rate.deny })
        }
        let roleRow
        if (userStatus) {
          try {
            roleRow = await userStatus.get(auth.user.id)
          } catch (err) {
            // База не ответила — это не «прав нет»: клиент может повторить.
            request.log.error({ route: route.url, code: err?.code, msg: String(err?.message || err).slice(0, 200) }, 'user status')
            return reply.code(503).send({ error: 'Сервис временно недоступен, повторите запрос' })
          }
        } else {
          const { data } = await auth.supabase.from('user_roles').select(ROLE_COLUMNS).eq('user_id', auth.user.id).maybeSingle()
          roleRow = data || null
        }
        if (!(await requirement(roleRow, { auth, isSuperadmin }))) return reply.code(403).send({ error: declared.deny })
        request.auth = { ...auth, roleRow }
      }
      if (declared.preBody) {
        // До тела: проверка в onRequest, раньше собственных onRequest маршрута (они опираются на request.auth). Прошла — запрос помечается.
        const early = async (request, reply) => {
          const refused = await userGuard(request, reply)
          if (refused) return refused
          PRE_BODY_PASSED.add(request)
        }
        route.onRequest = [early, ...[].concat(route.onRequest ?? [])]
        // Страховка: до preHandler запрос без метки дойти не должен (отказ в onRequest отвечает сам), но если дошёл — проверяется здесь.
        guards.push(async (request, reply) => {
          if (!PRE_BODY_PASSED.has(request)) return userGuard(request, reply)
        })
      } else {
        guards.push(userGuard)
      }
    } else {
      for (const method of methods) {
        const listed = approved.get(routeKey(method, route.url, ownHead(method, route)))
        if (!listed || listed.kind !== declared.kind) {
          throw new Error(`osp-api: маршрут ${method} ${route.url} открыт без входа, но его нет в утверждённом списке (src/open-routes.js)`)
        }
      }
      if (declared.kind === 'apiKey') {
        if (typeof declared.check !== 'function') throw new Error(`osp-api: у маршрута ${where} нет проверки ключа`)
        guards.push(async (request, reply) => {
          if (!await declared.check(request, reply)) return reply
        })
      }
    }
    if (schema) {
      guards.push(async (request, reply) => {
        const parsed = schema.safeParse(request.body)
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid request body' })
        request.body = parsed.data
      })
    }
    route.preHandler = [...guards, ...[].concat(route.preHandler ?? [])]

    for (const method of methods) {
      if (method === 'HEAD' && !ownHead(method, route)) continue // HEAD создаётся сам из GET — отдельной строкой не ведём
      table.push({
        method,
        url: route.url,
        kind: declared.kind,
        require: declared.kind === 'user' ? declared.require : null,
        reason: declared.reason ?? null,
        body: schema?.shape ? Object.keys(schema.shape).sort() : null,
        // Режим «проверки до тела» виден в снимке прав строкой: его выбор — решение о доступе. У прочих маршрутов поля нет.
        ...(declared.kind === 'user' && declared.preBody ? { preBody: true } : {}),
      })
    }
  })
}
