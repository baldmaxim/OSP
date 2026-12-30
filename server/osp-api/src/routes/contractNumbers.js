// Следующий номер договора подряда по объекту — для подстановки в заявку на заключение и в форму договора (src/lib/contractNumbers.js).
//
//   GET /api/contract-numbers/next?object_id=<uuid>[&request_id=<uuid>] → { number, code, year }
//                                     | { number: null, reason: 'no_object' | 'no_code' | 'exhausted' | 'has_contract' }
// request_id — заявка, которую правят: документ реестра по ней уже есть и останется — has_contract.
//
// Номер не бронируется: занять его может только сохранённый договор. Занят ли он, сервер проверяет ещё раз при записи (шлюз данных).
// Доступ — тем, кто вправе записать номер: правит реестр или доску заявок либо подаёт заявки; объект — только из своего охвата.
import { z } from 'zod'
import { access } from '../lib/access.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from '../lib/db.js'

export const CONTRACT_NUMBER_NEXT_URL = '/api/contract-numbers/next'
const WRITERS = ['contracts', 'doc_check_requests', 'doc_check_requests_create']
const ID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((v) => v.toLowerCase())
const QUERY = z.strictObject({ object_id: ID, request_id: ID.optional() })

export function registerContractNumbers(app, { contractNumbers = null, sectionRights = null }) {
  const send = (reply, status, body) => reply.code(status).header('cache-control', 'no-store').send(body)
  const unavailable = (reply) => send(reply.header('retry-after', '60'), 503, { error: DB_UNAVAILABLE_TEXT, code: DB_UNAVAILABLE })

  app.route({
    method: 'GET',
    url: CONTRACT_NUMBER_NEXT_URL,
    exposeHeadRoute: false,
    config: { access: access.user({ require: 'employee', deny: 'Только для сотрудников' }) },
    handler: async (request, reply) => {
      const query = QUERY.safeParse(request.query ?? {})
      if (!query.success) return send(reply, 400, { error: 'Неверный запрос: нужен object_id', code: 'invalid' })
      // Прежний портал (данные в Supabase): номер, как раньше, считает страница.
      if (!contractNumbers || !sectionRights) return unavailable(reply)
      const { who } = request.auth
      try {
        const rights = await sectionRights.get(who.userId)
        if (!rights || !WRITERS.some((section) => rights.can(section, 'edit'))) {
          return send(reply, 403, { error: 'Нет права подавать заявки или править реестр договоров', code: 'forbidden' })
        }
        return send(reply, 200, await contractNumbers.next({ who, objectId: query.data.object_id, requestId: query.data.request_id }))
      } catch (err) {
        request.log.error({ route: CONTRACT_NUMBER_NEXT_URL, code: String(err?.code || err?.name || '') }, 'contract number next')
        return unavailable(reply)
      }
    },
  })
}
