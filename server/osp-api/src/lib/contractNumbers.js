// Номера договоров подряда: следующий номер объекта и проверка, что номер не занят (решение владельца 30.12.2026: уникальность присвоенного
// номера проверяет сервер, а не база). Правила номера — общие со страницей (src/shared/contractNumbering.js), код объекта и счётчик —
// таблицы миграции 20270110; счётчик поднимает её же триггер при записи договора.
//
//   const numbers = createContractNumbers({ db })
//   await numbers.next({ who, objectId })   // → { number, code, year } | { number: null, reason: 'no_object' | 'no_code' | 'exhausted' | 'has_contract' }
//   const g = await numbers.guard({ who, rights, name, method, params, body, contentType })
//   //  null — номера запрос не касается; { refusal: { status, body } } — отказ в виде PostgREST; { release } — можно: записать и отпустить
//
// Что проверяет guard (зовёт шлюз данных, src/routes/dbGateway.js, после прав разделов и перед самой записью):
//   • contracts — новый договор с номером, смена номера, восстановление из «Удалённых»: номер не занят другим договором. Прежние повторы
//     правке остальных полей не мешают; ДС не проверяются — их номер живёт внутри договора;
//   • doc_check_requests — номер в заявке «Заключение: договор подряда» (с ним база создаёт договор реестра): не занят, а у не
//     администратора — ещё и следующий по счётчику: форма его подставляет, вписать свой нельзя. Восстановление заявки — номер её договора.
//     У остальных типов заявки номер — из документа, он вправе совпасть с договором реестра;
//   • запись «вставить или заменить» (Prefer: resolution=merge-duplicates) с номером, видом или восстановлением — отказ: какие строки она
//     заменит, до записи не видно. Портал так договоры и заявки не пишет.
//
// Два одновременных сохранения. Проверка и запись — разные запросы к базе, поэтому на это время номер занят очередью в памяти: по серии
// «КОД|ГГГГ» (по самому номеру, если он не по схеме). Очередь отпускается, когда PostgREST ответил, то есть запись уже видна следующему.
// osp-api работает одним процессом (deploy/docker/compose.yml); второй процесс потребовал бы блокировки в базе. Номер по схеме, записанный
// мимо сервера, по-прежнему ловит уникальный индекс contracts_scheme_number_uniq.
//
// Не удалось проверить (база не ответила, очередь занята дольше waitMs) — отказ 503: без проверки номер не записывается.
import { Buffer } from 'node:buffer'
import { codeKey, fullNumberKey, holdsNumber, moscowYear, nextFreeNumber, NUMBER_STALE, NUMBER_TAKEN, numberSeries } from '../shared/contractNumbering.js'

export const CONCLUDE_DP = 'conclude_dp'
// Заявки на заключение: смена вида внутри этой группы документ реестра не заменяет (public.doc_check_type_base = 'dp_conclusion').
const CONCLUSIONS = new Set([CONCLUDE_DP, 'conclude_sale', 'conclude_other', 'dp_conclusion'])
// Запись номера договора: эти таблицы и эти методы шлюз отдаёт на проверку.
export const writesContractNumber = (name, method) => (name === 'contracts' || name === 'doc_check_requests') && (method === 'POST' || method === 'PATCH')
export const NUMBER_WAIT_MS = 10_000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const same = (a, b) => Boolean(a) && Boolean(b) && String(a).toLowerCase() === String(b).toLowerCase()
const has = (row, key) => Object.hasOwn(row, key)
const written = (number) => String(number ?? '').trim() !== ''

const CONTRACT_ROW = `select id, object_id, contract_number as number, record_type as type, deleted_at is not null as deleted
  from public.contracts where id = $1::uuid`
// contract_back — договор ушёл в «Удалённые» вместе с заявкой и вернётся с ней (триггер doc_check_dp_conclusion_contract).
const REQUEST_ROW = `select r.id, r.object_id, r.doc_number as number, r.doc_type as type, r.deleted_at is not null as deleted,
    c.id as contract_id, c.contract_number, c.record_type as contract_type, c.status as contract_status,
    c.record_type = 'dp' and c.deleted_at is not null and coalesce((
      select l.event_type = 'soft_deleted' and l.new_value ? 'doc_check_request_deleted' from public.contract_audit_log l
      where l.contract_id = c.id order by l.changed_at desc, l.id desc limit 1), false) as contract_back
  from public.doc_check_requests r left join public.contracts c on c.doc_check_request_id = r.id where r.id = $1::uuid`

// Документ реестра, который останется у заявки, когда она станет заявкой на заключение договора подряда. ДС, с которым ещё не работали,
// база при такой смене вида уносит в «Удалённые» и создаёт договор с номером заявки (триггер doc_check_dp_conclusion_contract).
const staysLinked = (row) => Boolean(row.contract_id)
  && (row.contract_type === 'dp' || row.contract_status !== 'new_request' || CONCLUSIONS.has(row.type))

const refuse = (status, code, message, details = null) => ({ refusal: { status, body: { code, details, hint: null, message } } })
const badRequest = (message) => refuse(400, 'PGRST102', message)
const unchecked = () => refuse(503, 'OSP_UNAVAILABLE', 'Номер договора не проверен, поэтому запись не выполнена. Повторите через минуту')

// Очереди по именам. Имена берутся по порядку, поэтому встречных ожиданий нет. → функция «отпустить»; не дождались — null.
export function createNumberLocks({ waitMs = NUMBER_WAIT_MS } = {}) {
  const tails = new Map()
  async function one(name) {
    const before = tails.get(name) || Promise.resolve()
    let open
    const mine = new Promise((resolve) => { open = resolve })
    const tail = before.then(() => mine)
    tails.set(name, tail)
    // Имя убирается, только когда закончили все, кто был раньше: уберёт его опоздавший — следующий прошёл бы мимо держащего.
    tail.then(() => { if (tails.get(name) === tail) tails.delete(name) })
    let timer
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), waitMs) })
    const got = await Promise.race([before, late])
    clearTimeout(timer)
    // Не дождались: своё место в очереди сразу свободно, следующие ждут тех, кто был раньше.
    if (got === 'late') { open(); return null }
    return open
  }
  async function acquire(names) {
    const held = []
    const releaseAll = () => { while (held.length) held.pop()() }
    for (const name of [...new Set(names)].sort()) {
      const release = await one(name)
      if (!release) { releaseAll(); return null }
      held.push(release)
    }
    return releaseAll
  }
  return { acquire, size: () => tails.size }
}

// Тело записи → строки. Не JSON или не объекты — отказ: иначе номер в CSV или форме прошёл бы мимо проверки.
function parseRows(body, contentType) {
  if (!body || body.length === 0) return []
  const type = String(contentType).split(';')[0].trim().toLowerCase()
  if (type && type !== 'application/json' && !/^application\/(?:[\w.-]+\+)?json$/.test(type)) return null
  let parsed
  try { parsed = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : String(body)) } catch { return null }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.every((r) => r && typeof r === 'object' && !Array.isArray(r)) ? rows : null
}

// Правка одной строки: условие «id=eq.<uuid>». Другие условия её только сужают; без него — null.
function targetId(params) {
  const ids = params.getAll('id')
  const m = ids.length === 1 && /^eq\.(.+)$/.exec(ids[0])
  return m && UUID.test(m[1]) ? m[1].toLowerCase() : null
}

export function createContractNumbers({ db, now = () => new Date(), waitMs = NUMBER_WAIT_MS }) {
  const locks = createNumberLocks({ waitMs })

  // Объекты, доступные вошедшему (null — все); дальше чтение — служебное: занятым может быть и номер чужого объекта.
  async function scopeOf(tx, who) {
    if (!who) return null
    const ids = (await tx.query('select public.osp_object_scope()::text[] as ids')).rows[0]?.ids ?? null
    await tx.mark('internal')
    return ids && new Set(ids.map((id) => id.toLowerCase()))
  }
  const inScope = (scope, objectId) => !scope || (Boolean(objectId) && scope.has(String(objectId).toLowerCase()))

  // Кем заняты номера: договоры реестра и заявки на заключение, по которым договор не создался. Ключ номера → владельцы.
  async function holders(tx) {
    const { rows } = await tx.query(
      `select c.id, null::uuid as request_id, c.display_id::text as shown, c.object_id, c.contract_number as number, c.deleted_at is not null as deleted
         from public.contracts c where c.record_type = 'dp' and c.contract_number is not null
       union all
       select null, r.id, coalesce(to_jsonb(r) ->> 'request_number', '—'), r.object_id, r.doc_number, false
         from public.doc_check_requests r
        where r.doc_type = '${CONCLUDE_DP}' and r.deleted_at is null and r.doc_number is not null
          and not exists (select 1 from public.contracts c where c.doc_check_request_id = r.id)`)
    const taken = new Map()
    for (const row of rows) {
      const key = fullNumberKey(row.number)
      if (!holdsNumber(key, row.deleted)) continue
      if (taken.has(key)) taken.get(key).push(row)
      else taken.set(key, [row])
    }
    return taken
  }

  async function nextOf(tx, objectId, taken) {
    const object = objectId
      ? (await tx.query('select id, name, contract_code from public.objects where id = $1::uuid', [objectId])).rows[0] : null
    if (!object) return { number: null, reason: 'no_object' }
    const key = codeKey(object.contract_code)
    if (!key) return { number: null, reason: 'no_code' }
    const year = moscowYear(now())
    const counters = (await tx.query(
      'select code_key, year, last_number from public.contract_number_counters where code_key = $1 and year = $2', [key, year])).rows
    const next = nextFreeNumber(object, counters, (k) => taken.has(k), year)
    return next.number ? { number: next.number, code: next.code, year } : { number: null, reason: 'exhausted' }
  }

  // Следующий номер объекта для подстановки. Чужой объект — как несуществующий. requestId — заявка, которую правят: документ реестра по
  // ней уже есть и останется — номер меняют там, подставлять нечего.
  const next = ({ who, objectId, requestId = null }) => db.read(who, async (tx) => {
    const scope = await scopeOf(tx, who)
    if (!inScope(scope, objectId)) return { number: null, reason: 'no_object' }
    const request = requestId ? (await tx.query(REQUEST_ROW, [requestId])).rows[0] : null
    if (request && staysLinked(request)) return { number: null, reason: 'has_contract' }
    return nextOf(tx, objectId, await holders(tx))
  })

  // Какие номера собираются записать: [{ key, number, objectId, contractId, requestId, assign, inRegistry }] | null — номеров нет |
  // { refusal }. assign — номер новой заявки на заключение: не администратору — только следующий по счётчику; inRegistry — документ
  // реестра по заявке уже есть: её номер правит только администратор.
  async function wanted({ name, method, params, body, contentType, prefer }) {
    const rows = parseRows(body, contentType)
    if (!rows) return badRequest('Тело запроса не разобрано: договоры и заявки принимаются в JSON')
    const contracts = name === 'contracts'
    const field = contracts ? 'contract_number' : 'doc_number'
    const kind = contracts ? 'record_type' : 'doc_type'
    if (method === 'POST') {
      if (/resolution=merge-duplicates/.test(prefer) && rows.some((r) => has(r, field) || has(r, kind) || has(r, 'deleted_at'))) {
        return badRequest('Договоры и заявки с номером не заменяются загрузкой: новую запись добавляют, существующую меняют по её ID')
      }
      return rows.filter((r) => (contracts ? (r.record_type ?? 'dp') === 'dp' : r.doc_type === CONCLUDE_DP)).map((r) => {
        const number = contracts ? r.contract_number : r.doc_number
        return { number, key: fullNumberKey(number), objectId: r.object_id ?? null, contractId: contracts ? r.id ?? null : null,
          requestId: contracts ? null : r.id ?? null, assign: !contracts && written(number) }
      }).filter((i) => i.key || i.assign)
    }
    const patch = rows[0]
    if (!patch) return null
    const target = contracts ? 'dp' : CONCLUDE_DP
    const renumbers = has(patch, field) && written(patch[field])
    const revives = has(patch, 'deleted_at') && patch.deleted_at === null
    const retypes = patch[kind] === target
    if (!renumbers && !revives && !retypes) return null
    const id = targetId(params)
    // Пачкой номера не меняют; смена номера у многих строк сразу мимо проверки не проходит.
    if (!id) return badRequest('Номер, вид и восстановление меняются у одной записи: нужно условие id=eq.<id>')
    const row = await db.read(null, async (tx) => (await tx.query(contracts ? CONTRACT_ROW : REQUEST_ROW, [id])).rows[0])
    // Строки нет — менять нечего, ответит база.
    if (!row) return null
    const back = revives && row.deleted
    const objectId = has(patch, 'object_id') ? patch.object_id : row.object_id
    // Вместе с заявкой из «Удалённых» база вернёт её договор — с его номером.
    if (back && row.contract_back) {
      const key = fullNumberKey(row.contract_number)
      return key ? [{ key, number: row.contract_number, objectId, rowObjectId: row.object_id, contractId: row.contract_id, requestId: row.id, assign: false }] : null
    }
    if ((patch[kind] ?? row.type) !== target) return null
    const number = has(patch, field) ? patch[field] : row.number
    const key = fullNumberKey(number)
    const moved = key ? key !== fullNumberKey(row.number) : written(number) && String(number).trim() !== String(row.number ?? '').trim()
    // У заявки, документ которой остаётся в реестре, номер живёт там: ни смена типа, ни восстановление его не присваивают.
    const linked = !contracts && staysLinked(row)
    const becomes = row.type !== target && !linked
    // Номер прежний и запись его уже занимала: старые повторы не мешают править остальное.
    if (!moved && !becomes && !(back && !linked)) return null
    if (moved && linked) return [{ key, number, objectId, rowObjectId: row.object_id, contractId: row.contract_id, requestId: row.id, inRegistry: true }]
    const assign = !contracts && (moved || becomes) && written(number)
    if (!key && !assign) return null
    return [{ key, number, objectId, rowObjectId: row.object_id, contractId: contracts ? row.id : row.contract_id, requestId: contracts ? null : row.id, assign }]
  }

  function takenText({ number, holder, scope, rights }) {
    const head = `Номер «${String(number).trim()}»`
    const tail = 'Номера договоров не повторяются'
    // ID — только тем, кому этот договор и так виден.
    if (!holder || !inScope(scope, holder.object_id)) return `${head} уже занят. ${tail}`
    if (!rights?.can(holder.request_id ? 'doc_check_requests' : 'contracts', 'view')) return `${head} уже занят. ${tail}`
    if (holder.request_id) return `${head} уже стоит в заявке на заключение ID ${holder.shown}. ${tail}`
    return `${head} уже есть у договора ID ${holder.shown}${holder.deleted ? ' (в «Удалённых»)' : ''}. ${tail}`
  }

  async function problem({ who, rights, items }) {
    return db.read(who, async (tx) => {
      const scope = await scopeOf(tx, who)
      const taken = await holders(tx)
      const seen = new Set()
      for (const item of items) {
        // Объект вне охвата (и договор без объекта у того, чей охват ограничен): запись не пропустит база, а про номера сервер молчит.
        const from = has(item, 'rowObjectId') ? item.rowObjectId : item.objectId
        if (!inScope(scope, from) || !inScope(scope, item.objectId)) continue
        const holder = (taken.get(item.key) || []).find((h) => !same(h.id, item.contractId) && !same(h.request_id, item.requestId))
        if (item.inRegistry && !rights?.admin) {
          return refuse(403, '42501', 'По заявке уже есть документ в «Реестре по договорам»: номер меняют там')
        }
        if (item.assign && !rights?.admin) {
          const fresh = await nextOf(tx, item.objectId, taken)
          if (!fresh.number) {
            return refuse(403, '42501', fresh.reason === 'exhausted'
              ? 'Номера договоров этого объекта за год закончились. Обратитесь к администратору'
              : 'Номер не присвоен: у объекта нет кода для номеров договоров. Подайте заявку без номера')
          }
          if (fullNumberKey(fresh.number) !== item.key) {
            return refuse(409, NUMBER_STALE, `Номер «${String(item.number).trim()}» уже не следующий: теперь это ${fresh.number}`, fresh.number)
          }
        }
        if (holder) return refuse(409, '23505', takenText({ number: item.number, holder, scope, rights }), NUMBER_TAKEN)
        if (item.key && seen.has(item.key)) return refuse(409, '23505', `Номер «${String(item.number).trim()}» повторяется в самой загрузке. Номера договоров не повторяются`, NUMBER_TAKEN)
        seen.add(item.key)
      }
      return null
    })
  }

  async function guard({ who = null, rights = null, name, method, params, body, contentType = '', prefer = '', log = null }) {
    if (!writesContractNumber(name, method)) return null
    let release = null
    try {
      const items = await wanted({ name, method, params, body, contentType, prefer })
      if (!items || items.refusal) return items || null
      if (!items.length) return null
      release = await locks.acquire(items.map((i) => numberSeries(i.key) || i.number))
      if (!release) return unchecked()
      const stop = await problem({ who, rights, items })
      if (!stop) return { release }
      release()
      return stop
    } catch (err) {
      release?.()
      log?.error({ code: String(err?.code || err?.name || '') }, 'contract number check')
      return unchecked()
    }
  }

  return { next, guard }
}
