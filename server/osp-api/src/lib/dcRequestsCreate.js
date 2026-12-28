// Заявки на ДС, созданные клиентским ключом (src/lib/dcRequestsCreateApi.js): списки для выбора, создание, «чья заявка» для файлов.
//
//   const store = createDcRequestsCreate({ db, isReadOnly })
//   await store.objects({ q, limit, cursor }) / store.counterparties({ q, inn, limit, cursor })   // → { items, nextCursor }
//   await store.create({ key, author, input })     // → { created, id, requestNumber, uploadUntil }; бросает CreateError
//   await store.uploadState({ keyId, requestId })  // → 'open' | 'closed' | 'not_found'
//
// Создание — одна служебная транзакция (db.write(null)): заявка, запись «этот ключ создал эту заявку» и строка истории — все или ни одной.
// Что ставит сервер: стадия — как у новой заявки портала (contract_check, значение колонки по умолчанию), автор — «API: <название ключа>». Полей
// отдела (проверка по договору, «Статус ОКС», СТО, ответственные, согласованные суммы, договор, папка) у клиента нет: их нет в INSERT_FIELDS.
//
// Повтор. ID заявки задаёт клиент. Тот же ключ, ID и поля — прежняя заявка (created: false), вторая не создаётся; другие поля — конфликт, правки
// здесь нет. Одновременные повторы идут по очереди: advisory-блокировка по ID. Чужой или занятый ID — конфликт без подробностей.
import { createHash } from 'node:crypto'
import { createCounterpartiesData, decodeCursor, encodeCursor } from './counterpartiesData.js'
import { UPLOAD_WINDOW_MS } from './dcRequestsCreateApi.js'

// Поля клиента → колонки dc_requests (имена совпадают). Порядок — порядок отпечатка: новое поле — в конец, без значения оно отпечаток не меняет.
export const INSERT_FIELDS = Object.freeze([
  'object_id', 'counterparty_id', 'ds_number', 'works_description', 'ds_type', 'material_type', 'division', 'expected_approval_date',
  'amount_before', 'amount_contractor', 'vor_amount_before', 'notes',
])

// kind: 'conflict' | 'object' | 'counterparty' | 'readonly'
export class CreateError extends Error {
  constructor(kind) {
    super(`dc request create: ${kind}`)
    this.name = 'CreateError'
    this.kind = kind
  }
}

const hashOf = (input) => createHash('sha256')
  .update(JSON.stringify(INSERT_FIELDS.filter((f) => input[f] != null).map((f) => [f, input[f]]))).digest('hex')
const likeEscape = (q) => q.replace(/[\\%_]/g, '\\$&')

export function createDcRequestsCreate({ db, isReadOnly = () => false }) {
  const cps = createCounterpartiesData(db)

  async function objects({ q = null, limit, cursor = null }) {
    const after = cursor === null ? null : decodeCursor({ q }, cursor)
    const rows = await db.read(null, async (tx) => (await tx.query(
      `select o.id, o.name from public.objects o
        where ($1::text is null or o.name ilike $1 escape '\\')
          and ($2::text is null or (o.name, o.id) > ($2::text, $3::uuid))
        order by o.name, o.id limit $4`,
      [q === null ? null : `%${likeEscape(q)}%`, after?.name ?? null, after?.id ?? null, limit + 1])).rows)
    const page = rows.slice(0, limit)
    return { items: page.map(({ id, name }) => ({ id, name })), nextCursor: rows.length > limit ? encodeCursor({ q }, page.at(-1)) : null }
  }

  // Тот же список, что у API «Контрагенты» (без удалённых), но только ID, название и ИНН: статус («чёрный список») и КПП ключу не отдаются.
  async function counterparties(query) {
    const { items, nextCursor } = await cps.list(query)
    return { items: items.map(({ id, name, inn }) => ({ id, name, inn })), nextCursor }
  }

  async function create({ key, author, input }) {
    if (isReadOnly({ fresh: true })) throw new CreateError('readonly')
    const hash = hashOf(input)
    const result = (created, row) => ({
      created, id: row.id, requestNumber: row.request_number, uploadUntil: new Date(new Date(row.created_at).getTime() + UPLOAD_WINDOW_MS).toISOString(),
    })
    return db.write(null, async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtextextended('dc_requests_create:' || $1, 0))", [input.id])
      const known = (await tx.query(
        `select r.id, r.request_number, o.created_at, o.api_key_id, o.input_hash
           from public.dc_requests r left join osp_private.dc_request_api_origins o on o.dc_request_id = r.id
          where r.id = $1::uuid`, [input.id])).rows[0]
      if (known) {
        if (known.api_key_id !== key.id || known.input_hash !== hash) throw new CreateError('conflict')
        return result(false, known)
      }
      if (!(await tx.query('select 1 from public.objects where id = $1::uuid', [input.object_id])).rows.length) throw new CreateError('object')
      if (input.counterparty_id != null
        && !(await tx.query('select 1 from public.counterparties where id = $1::uuid and deleted_at is null', [input.counterparty_id])).rows.length) {
        throw new CreateError('counterparty')
      }
      const row = (await tx.query(
        `insert into public.dc_requests (id, created_by_name, ${INSERT_FIELDS.join(', ')})
         values ($1, $2, ${INSERT_FIELDS.map((_, i) => `$${i + 3}`).join(', ')}) returning id, request_number`,
        [input.id, author, ...INSERT_FIELDS.map((f) => input[f] ?? null)])).rows[0]
      const origin = (await tx.query(
        'insert into osp_private.dc_request_api_origins (dc_request_id, api_key_id, input_hash) values ($1, $2, $3) returning created_at',
        [input.id, key.id, hash])).rows[0]
      // Строка истории — как у заявки, созданной на странице (DcRequestsPage.jsx, logDcEvent).
      await tx.query(
        `insert into public.dc_request_audit_log (dc_request_id, event_type, description, changed_by_name, changed_by_role)
         values ($1, 'created', $2, $3, 'api')`,
        [input.id, `Заявка создана${input.ds_number ? ` (№ ДС ${input.ds_number})` : ''}`, author])
      if (isReadOnly({ fresh: true })) throw new CreateError('readonly')
      return result(true, { ...row, created_at: origin.created_at })
    })
  }

  // Заявка этого ключа, не в «Удаленных». Нет, удалена или чужая — один ответ: чужие заявки ключ не различает.
  async function uploadState({ keyId, requestId }) {
    const row = await db.read(null, async (tx) => (await tx.query(
      `select o.created_at > now() - $3 * interval '1 millisecond' as open
         from osp_private.dc_request_api_origins o join public.dc_requests r on r.id = o.dc_request_id
        where o.dc_request_id = $1::uuid and o.api_key_id = $2::uuid and r.deleted_at is null`,
      [requestId, keyId, UPLOAD_WINDOW_MS])).rows[0])
    if (!row) return 'not_found'
    return row.open ? 'open' : 'closed'
  }

  return { objects, counterparties, create, uploadState }
}
