// Административная настройка живых ВОР (Э4б, контракт v1 ред. 4). Только новый портал с собственной базой.
// Права — config.access и DEFINER-функции под реальным who. До обращения к EstiMat проверяем администратора
// и, если он указан, объект; при записи повторная проверка в SQL. Здесь нет чтения состава или цен.
import { z } from 'zod'
import { access, isEmployeeRole } from '../lib/access.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { EstimatError } from '../lib/estimatClient.js'
import { ESTIMAT_NO_SCHEMA_CODES } from '../lib/estimatCapability.js'
import { normMatchName } from '../shared/matchName.js'

const uuid = z.guid().transform((v) => v.toLowerCase())
const EMPTY = z.strictObject({})
const OBJECT_PARAMS = z.strictObject({ objectId: uuid })
const BINDING_BODY = z.strictObject({ projectId: uuid })
const LIVE_BODY = z.strictObject({ liveEnabled: z.boolean() })
const PROJECTS_QUERY = z.strictObject({ objectId: uuid.optional(), q: z.string().trim().max(300).optional() })
const ADMIN = { require: 'admin', deny: 'Только администратор' }
const RATE_ADMIN = { ...ADMIN, rate: { limiter: 'estimatAdmin', deny: 'Слишком часто — повторите через минуту' } }

const reasonText = {
  no_db: 'Живые ВОР EstiMat доступны только на портале с собственной базой',
  no_schema: 'Схема живых ВОР EstiMat ещё не установлена',
  db_error: 'База живых ВОР EstiMat временно недоступна',
  off: 'Живые ВОР EstiMat выключены',
  read_only: READONLY_TEXT,
  estimat_stopping: 'Служба останавливается — повторите позже',
  config_invalid: 'Некорректные настройки подключения к EstiMat',
  not_configured: 'Подключение к EstiMat не настроено на сервере',
  not_checked: 'Подключение к EstiMat ещё не проверено',
  unauthorized: 'EstiMat не принимает ключ ОСП',
  missing_scope: 'У служебной учётки EstiMat нет необходимых прав чтения',
  key_narrowed: 'Ключ EstiMat сужен до одного объекта',
  key_expired: 'Срок действия ключа EstiMat истёк',
  wrong_role: 'Для подключения нужна служебная учётка инженера-сметчика EstiMat',
  not_in_api: 'Во внешнем API EstiMat пока нет операции чтения содержимого ВОР',
  estimat_unavailable: 'EstiMat временно недоступен — повторите позже',
}
const sqlErrors = {
  EM403: [403, 'forbidden', 'Недостаточно прав'],
  EM404: [404, 'not_found', 'Объект или привязка не найдены'],
  EM409: [409, 'project_taken', 'Проект EstiMat уже привязан к другому объекту'],
  EM422: [422, 'invalid', 'Неверные данные'],
}
const parse = (schema, value) => {
  const r = schema.safeParse(value ?? {})
  return r.success ? r.data : null
}
const problem = (reply, status, code, error) => reply.code(status).send({ error, code })
const bad = (reply) => problem(reply, 400, 'invalid', 'Неверный запрос')
const forbidden = (reply) => problem(reply, 403, 'forbidden', 'Недостаточно прав')
const notFound = (reply) => problem(reply, 404, 'not_found', 'Объект или привязка не найдены')

// Явные списки полей: ни дополнительные данные SQL, ни состав, ни цены в административный ответ не попадают.
const objectOf = (o) => ({ objectId: o.objectId, objectName: o.objectName })
const bindingOf = (b) => ({
  objectId: b.objectId, objectName: b.objectName, projectId: b.projectId,
  projectCode: b.projectCode ?? null, projectName: b.projectName ?? null,
  boundBy: b.boundBy ?? null, boundAt: b.boundAt, updatedAt: b.updatedAt, liveEnabled: b.liveEnabled,
})
const changedBindingOf = (b) => ({ ...bindingOf(b), changed: b.changed })
const stateOf = (s) => {
  if (!Array.isArray(s?.objects) || !Array.isArray(s?.bindings)) throw new Error('estimat: неверный ответ функции состояния')
  return { objects: s.objects.map(objectOf), bindings: s.bindings.map(bindingOf) }
}

// Только подсказка администратору по названию, не автопривязка. Заимствовано из прежней привязки EstiMat.
export function projectNameKey(value) {
  return normMatchName(value)
    .replace(/[.,;:!?()[\]{}\\/|_№#+*=<>~^"'«»„“”‐‑‒–—―-]/g, ' ')
    .replace(/(^|\s)жилой\s+комплекс(?=\s|$)/g, ' ')
    .replace(/(^|\s)жк(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function projectMatch(objectName, projectName) {
  const a = projectNameKey(objectName)
  const b = projectNameKey(projectName)
  if (!a || !b) return null
  if (a === b || a.replace(/\s/g, '') === b.replace(/\s/g, '')) return { kind: 'exact', score: 1 }
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  if (short.length >= 3 && long.replace(/\s/g, '').includes(short.replace(/\s/g, ''))) return { kind: 'contains', score: 0.8 }
  return null
}

export function registerEstimat(app, { db, isReadOnly, estimat }) {
  const { capability, api, config, abortSignal } = estimat
  const schemaProblem = (reply) => {
    const reason = capability.schemaReason() || 'db_error'
    return problem(reply, 503, reason, reasonText[reason])
  }
  const stopping = (reply) => abortSignal.aborted && problem(reply, 503, 'estimat_stopping', reasonText.estimat_stopping)
  const barrier = (reply) => stopping(reply) || (isReadOnly() && problem(reply, 503, READONLY_CODE, READONLY_TEXT))
  // Только утверждённые функции; SQL фиксирован, значения — параметры. Все вызовы функций под who.
  const readState = (who) => db.read(who, async (tx) => stateOf((await tx.query('select osp_private.estimat_admin_state() as r')).rows[0].r))
  const writeBinding = (who, sql, values) => db.write(who, async (tx) => {
    // Получение соединения с базой могло ожидать; не начинать SQL-запись после остановки.
    if (abortSignal.aborted) throw new EstimatError('aborted', 'Служба останавливается')
    return (await tx.query(sql, values)).rows[0].r
  })
  const whoOf = (request) => request.auth.who

  const route = ({ method, url, rate = false, body, handler }) => app.route({
    method, url,
    config: { access: access.user(rate ? RATE_ADMIN : ADMIN), ...(body ? { body } : {}) },
    onSend: async (_request, reply, payload) => { reply.header('Cache-Control', 'private, no-store'); return payload },
    handler: async (request, reply) => {
      // Дополнительная граница кэшированной проверки маршрута (в том числе для суперадминов):
      // активный сотрудник, не подрядчик; настоящий администратор перепроверяется DEFINER-функцией.
      if (!whoOf(request)?.userId || !isEmployeeRole(request.auth.roleRow)) return forbidden(reply)
      if (stopping(reply)) return reply
      try {
        return await handler(request, reply)
      } catch (err) {
        const sql = Object.hasOwn(sqlErrors, err?.code) && sqlErrors[err.code]
        if (sql) return problem(reply, ...sql)
        if (err instanceof EstimatError) {
          if (err.code === 'aborted' && stopping(reply)) return reply
          if (err.code === 'auth' || err.code === 'scope') {
            capability.keyFailed(err)
            const reason = capability.keyReason()
            return problem(reply, 502, reason, reasonText[reason])
          }
          if (err.code === 'not_found') return problem(reply, 404, 'project_not_found', 'Проект не найден в EstiMat или недоступен ключу')
          request.log.warn({ route: url }, 'estimat: отказ внешней системы')
          return problem(reply, 502, 'estimat_unavailable', reasonText.estimat_unavailable)
        }
        const noSchema = ESTIMAT_NO_SCHEMA_CODES.includes(err?.code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)
        if (noSchema) capability.schemaFailed()
        request.log.warn({ route: url }, 'estimat: не удалось выполнить административную операцию')
        return problem(reply, 503, noSchema ? 'no_schema' : 'db_error', reasonText[noSchema ? 'no_schema' : 'db_error'])
      }
    },
  })

  // Настройка пилота разрешена и при выключенном live. Каждая явная админская команда сначала
  // проверяет фактическую схему и читает admin_state под пользователем, затем — внешний API.
  async function adminState(request, reply) {
    if (!(await capability.refresh({ external: false }))) {
      if (!stopping(reply)) schemaProblem(reply)
      return null
    }
    if (stopping(reply)) return null
    return readState(whoOf(request))
  }
  async function requireConnection(reply) {
    await capability.refresh({ external: true, admin: true })
    if (stopping(reply)) return false
    if (!capability.schemaReady()) { schemaProblem(reply); return false }
    if (capability.keyReady()) return true
    const reason = capability.keyReason()
    problem(reply, reason === 'not_configured' ? 409 : reason === 'config_invalid' ? 503 : 502, reason, reasonText[reason] || reasonText.estimat_unavailable)
    return false
  }

  route({
    method: 'GET', url: '/api/estimat/status',
    handler: async (request, reply) => {
      if (!parse(EMPTY, request.query)) return bad(reply)
      const ready = await capability.refresh({ external: false })
      // При старой базе/до миграции не вызываем несуществующие функции; администратору только
      // состояние возможности, не чужие данные или ключ. Если схема есть — реальная проверка права.
      const state = ready ? await readState(whoOf(request)) : { bindings: [], objects: [] }
      const readOnly = isReadOnly()
      const reason = readOnly ? 'read_only' : capability.reason()
      return {
        enabled: capability.active() && !readOnly, disabledReason: reason, disabledMessage: reason ? reasonText[reason] : null,
        schemaReady: capability.schemaReady(), liveEnabled: config.live, inboundRequested: config.inbound, liveVor: capability.liveVor(),
        configErrors: [...config.configErrors], connection: capability.info(), ...state,
      }
    },
  })

  route({
    method: 'GET', url: '/api/estimat/admin/projects', rate: true,
    handler: async (request, reply) => {
      const q = parse(PROJECTS_QUERY, request.query)
      if (!q) return bad(reply)
      const st = await adminState(request, reply)
      if (!st) return reply
      let object = null
      if (q.objectId) {
        const row = st.objects.find((o) => o.objectId === q.objectId)
        if (!row) return notFound(reply)
        object = { ...row, projectId: st.bindings.find((b) => b.objectId === q.objectId)?.projectId ?? null }
      }
      if (!(await requireConnection(reply))) return reply
      const byProject = new Map(st.bindings.map((b) => [b.projectId, b]))
      const search = q.q?.toLowerCase()
      const listed = await api.listProjects({ signal: abortSignal })
      if (stopping(reply)) return reply
      const projects = listed
        .filter((p) => !search || p.name.toLowerCase().includes(search) || p.code.toLowerCase().includes(search))
        .map((p) => {
          const b = byProject.get(p.id)
          return { id: p.id, code: p.code, name: p.name, address: p.address, status: p.status,
            boundObjectId: b?.objectId ?? null, boundObjectName: b?.objectName ?? null,
            match: object ? projectMatch(object.objectName, p.name) : null }
        })
      projects.sort((x, y) => (y.match?.score ?? 0) - (x.match?.score ?? 0) || x.code.localeCompare(y.code) || x.id.localeCompare(y.id))
      return { object, projects }
    },
  })

  route({
    method: 'PUT', url: '/api/estimat/admin/bindings/:objectId', rate: true, body: BINDING_BODY,
    handler: async (request, reply) => {
      const p = parse(OBJECT_PARAMS, request.params)
      if (!p || !parse(EMPTY, request.query)) return bad(reply)
      if (barrier(reply)) return reply
      const st = await adminState(request, reply)
      if (!st) return reply
      if (!st.objects.some((o) => o.objectId === p.objectId)) return notFound(reply)
      if (!(await requireConnection(reply))) return reply
      const project = await api.getProject(request.body.projectId, { signal: abortSignal })
      if (stopping(reply)) return reply
      if (project.id !== request.body.projectId) throw new EstimatError('invalid', 'EstiMat: идентификатор проекта не совпал')
      if (barrier(reply)) return reply
      const result = await writeBinding(whoOf(request), 'select osp_private.estimat_binding_set($1::uuid,$2::uuid,$3::text,$4::text) as r',
        [p.objectId, project.id, project.code, project.name])
      return changedBindingOf(result)
    },
  })

  route({
    method: 'DELETE', url: '/api/estimat/admin/bindings/:objectId', body: EMPTY,
    handler: async (request, reply) => {
      const p = parse(OBJECT_PARAMS, request.params)
      if (!p || !parse(EMPTY, request.query)) return bad(reply)
      if (barrier(reply)) return reply
      const st = await adminState(request, reply)
      if (!st) return reply
      if (barrier(reply)) return reply
      const result = await writeBinding(whoOf(request), 'select osp_private.estimat_binding_delete($1::uuid) as r', [p.objectId])
      return { deleted: result.deleted }
    },
  })

  route({
    method: 'PATCH', url: '/api/estimat/admin/bindings/:objectId/live', body: LIVE_BODY,
    handler: async (request, reply) => {
      const p = parse(OBJECT_PARAMS, request.params)
      if (!p || !parse(EMPTY, request.query)) return bad(reply)
      if (barrier(reply)) return reply
      const st = await adminState(request, reply)
      if (!st) return reply
      if (barrier(reply)) return reply
      const result = await writeBinding(whoOf(request), 'select osp_private.estimat_binding_live_set($1::uuid,$2::boolean) as r',
        [p.objectId, request.body.liveEnabled])
      return changedBindingOf(result)
    },
  })
}
