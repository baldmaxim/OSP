// Шлюз данных: /api/db/<таблица> и /api/db/rpc/<функция> → PostgREST на этом же сервере → база Яндекса.
//
// Портал шлёт сюда те же запросы, что слал в Supabase (тот же построитель запросов, src/api/db.js);
// язык запросов разбирает PostgREST — тот же компонент, что работает в Supabase. PostgREST слушает
// только 127.0.0.1 и принимает запросы только с внутренним токеном шлюза.
//
// Что делает шлюз до того, как запрос попадёт в базу:
//   1. Кто это: токен входа проверяется (как у остальных маршрутов); без токена — аноним. В режимах своего
//      входа (AUTH_MODE both | own) — единая проверка src/lib/principal.js: своя сессия из cookie (жива,
//      учётка одобрена; меняющий запрос — с CSRF и с самого портала; временный пароль — сначала сменить).
//   2. Что можно: список allow.json — выдача прав прода как есть (scripts/build-db-allow.mjs). Таблица,
//      действие, функция и каждая связанная таблица в select должны быть разрешены этому виду
//      пользователя. В базе одна учётка, и эту часть прав там выразить нечем.
//   3. В PostgREST уходит свой короткоживущий токен с минимумом данных (кто, роль, почта). Токен
//      браузера дальше шлюза не идёт.
//   4. Режим «только чтение» (файл-переключатель) — барьер записи на время переноса данных.
// Строки делит база: правила по строкам действуют и на владельца (migration/target/sql/load-single-owner.sql).
//
// Учётка с регистрации на сайте (user_roles.self_registered) проходит ещё и свой короткий список
// (src/data/allow-self-contractor.json): всё остальное для неё не существует, даже если правило базы ошибочно разрешило бы.
// Список закрыт по умолчанию, новая таблица или функция сама в него не попадает.
//
// Без входа и у любого подрядчика (с регистрации или от администратора — то, что шлюз решает по его списку) ограничена и форма
// запроса (restrictedQueryProblem): этим страницам нужны только простые условия, всё остальное — отказ; ограничены и число
// запросов, и одновременные запросы, и тело. У подрядчика от администратора — свой общий предел одновременных запросов (25.11.2026).
//
// Права разделов (src/lib/dbSections.js, карта src/data/db-sections.json): после списка — какое право раздела нужно на
// действие с таблицей, на каждую связанную таблицу в select и на вызов функции; права — из базы по пользователю из сессии
// (src/lib/sectionRights.js). Подрядчик проходит вместо карты свой явный список (src/data/allow-contractor.json): всё
// остальное ему закрыто, даже если правило базы ошибочно разрешило бы.
//
// Защищённые колонки (src/lib/dbProtectedColumns.js, список src/data/db-protected-columns.json): колонки Контур.Фокус, ОГРН и полное
// наименование контрагента обычным путём шлюза не читаются и не пишутся ни у кого — любая роль, любой режим проверки разделов,
// включая администратора и аноним. «*» у таких таблиц переписывается в явный перечень базовых колонок. Проверка стоит сразу после
// списка allow.json, до прав разделов и профиля недоверенного: ни один из них её не отключает. Вложение, чьё имя не таблица шлюза
// (например, имя колонки-ключа: «winner_counterparty_id(id, ogrn)»), она отказывает сама, не полагаясь на список allow.json.
//
// Служебный ключ API «Тендеры» или «Заявки на ДС» (заголовок X-API-Key, src/lib/serviceApi.js): вместо пользователя — роль service_role,
// права — карта разделов по правилам ключа (только разделы его профиля, справочное чтение — короткий список, всегда enforce). Ключ и вход
// пользователя одновременно — отказ. Вызов пишется в журнал ключа.
//
// Номера договоров (src/lib/contractNumbers.js): перед записью договора или заявки на заключение с номером шлюз спрашивает, не занят ли он,
// и держит номер за этим запросом, пока PostgREST не ответит. Проверка стоит после прав; прав она не даёт.
//
// Отказы шлюза имеют тот же вид и коды, что отказы PostgREST: портал уже умеет их показывать.
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { SignJWT } from 'jose'
import { parseUpstream, upstreamFetch } from '../lib/upstreamFetch.js'
import { access } from '../lib/access.js'
import { bearerToken } from '../lib/keys.js'
import { csrfProblem, clearSessionCookies } from '../lib/principal.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { bodyColumnsProblem, decideSections, loadSectionMap } from '../lib/dbSections.js'
import { guardBody, guardQuery, loadProtectedColumns } from '../lib/dbProtectedColumns.js'
import { columnNames, listValue, logicFields, logicPath, selectSyntax, treePath } from '../lib/postgrestSyntax.js'
import { hasKeyHeader, TEXT as SERVICE_TEXT } from '../lib/serviceApi.js'
import { writesContractNumber } from '../lib/contractNumbers.js'

export const GATEWAY_METHODS = ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE']
export const GATEWAY_URL = '/api/db/*'
export const GATEWAY_REASON = 'шлюз данных: вход и права проверяет сам, аноним — только чтение по списку allow.json'
// Тело запроса: массовые вставки (импорт ведомостей и КП) бывают большими.
export const GATEWAY_BODY_LIMIT = 50 * 1024 * 1024
const INTERNAL_TOKEN_TTL_S = 60
const UPSTREAM_TIMEOUT_MS = 125_000
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const ACTION = { GET: 'select', HEAD: 'select', POST: 'insert', PATCH: 'update', DELETE: 'delete' }
const REQUEST_HEADERS = ['accept', 'content-type', 'prefer', 'range', 'range-unit']
// Content-Location не передаётся: PostgREST повторяет в нём всю строку запроса, и при длинном фильтре
// (.in() на сотню id — от ~4 КБ) заголовок ответа не помещался в буфер nginx сайта — 502 у всех таких
// запросов. supabase-js его не читает.
const RESPONSE_HEADERS = ['content-type', 'content-range', 'preference-applied', 'location', 'range-unit']

const pgError = (code, message) => ({ code, details: null, hint: null, message })

// Список учётки с регистрации. Кабинету большие тела не нужны (ни ей, ни подрядчику от администратора): сохранение цен — порциями до
// 500 строк.
export const SELF_REGISTERED_ALLOW = JSON.parse(fs.readFileSync(new URL('../data/allow-self-contractor.json', import.meta.url), 'utf8'))
export const SELF_REGISTERED_BODY_LIMIT = 2 * 1024 * 1024
// Подрядчик (учётка с организацией или роль contractor): только то, что вызывает его кабинет.
export const CONTRACTOR_ALLOW = JSON.parse(fs.readFileSync(new URL('../data/allow-contractor.json', import.meta.url), 'utf8'))
export const SECTION_MAP = loadSectionMap()
export const PROTECTED_COLUMNS = loadProtectedColumns()

// Какие действия нужны запросу к таблице (то же, что проверяет decide): вставка с заменой — ещё и изменение; ответ со
// строками — ещё и чтение.
export function neededActions(method, prefer = '', select = '') {
  const need = new Set([ACTION[method]])
  if (method === 'POST' && /resolution=merge-duplicates/.test(prefer)) need.add('update')
  if (method !== 'GET' && method !== 'HEAD' && (/return=representation/.test(prefer) || select)) need.add('select')
  return [...need]
}

// Имена связанных таблиц в параметре select: «*, objects(name), winner:counterparties!fk(id, name)».
// Связь — имя перед открывающей скобкой (без псевдонима «alias:», подсказок «!…» и «...» разворота).
// Всё, что не разбирается однозначно, — отказ: лучше не пропустить запрос, чем пропустить не тот.
export function embeddedRelations(select) {
  const names = new Set()
  const text = String(select ?? '')
  let token = ''
  for (const ch of text) {
    if (ch === '"') throw new Error('имена в кавычках в select не поддерживаются')
    if (ch === '(') {
      let name = token.trim()
      if (name.startsWith('...')) name = name.slice(3)
      // Псевдоним отделяется одним двоеточием; «::» — приведение типа, перед скобкой его не бывает.
      if (name.includes('::')) throw new Error('приведение типа перед скобкой в select')
      const colon = name.indexOf(':')
      if (colon !== -1) name = name.slice(colon + 1)
      name = name.split('!')[0].trim()
      if (!IDENT.test(name)) throw new Error('непонятное имя связи в select')
      names.add(name)
      token = ''
    } else if (ch === ',' || ch === ')') {
      token = ''
    } else {
      token += ch
    }
  }
  return [...names]
}

// Форма запроса для тех, кому не верим: без входа и подрядчик (с регистрации или от администратора). → null или текст отказа.
const RESTRICTED_FILTER = /^(?:not\.)?(?:eq|neq|gt|gte|lt|lte|in|is)\./
const RESTRICTED_ORDER = /^[A-Za-z_][A-Za-z0-9_]*(?:\.(?:asc|desc))?(?:\.nulls(?:first|last))?(?:,[A-Za-z_][A-Za-z0-9_]*(?:\.(?:asc|desc))?(?:\.nulls(?:first|last))?)*$/
const RESTRICTED_SELECT = /^[A-Za-z0-9_,*\s]*$/
const RESTRICTED_VALUE_MAX = 4000
export function restrictedQueryProblem(params) {
  for (const [key, value] of params) {
    if (value.length > RESTRICTED_VALUE_MAX) return `слишком длинное значение ${key}`
    if (key === 'select') { if (!RESTRICTED_SELECT.test(value)) return 'select — только имена колонок'; continue }
    if (key === 'order') { if (!RESTRICTED_ORDER.test(value)) return 'order — только имена колонок'; continue }
    if (key === 'limit' || key === 'offset') { if (!/^\d{1,9}$/.test(value)) return `${key} — только число`; continue }
    // Остальное — условие на колонку: только простые сравнения. or, and, like, match, fts и связанные таблицы — нет.
    if (!IDENT.test(key) || key === 'or' || key === 'and' || key === 'not' || !RESTRICTED_FILTER.test(value)) return `условие ${key} не поддерживается`
  }
  return null
}

// Колонки таблицы, которые подрядчику можно читать (allow-contractor.json, readColumns): остальное в строке — служебное
// (например, кто из сотрудников разрешил цены снабжения) — закрыто. Запрос к такой таблице обязан перечислить колонки в select,
// а условия и сортировка — только по ним: иначе значение закрытой колонки можно было бы вытянуть фильтром или порядком строк.
// Вызывается после restrictedQueryProblem: в select уже только имена колонок и «*». null — можно; иначе текст отказа.
export function contractorReadColumnsProblem(allow, table, params) {
  const cols = allow?.readColumns?.[table]
  if (!cols) return null
  const open = new Set(cols)
  const select = (params.get('select') || '').split(',').map((c) => c.trim()).filter(Boolean)
  if (!select.length || select.includes('*')) return `permission denied for table ${table}: перечислите колонки в select`
  const used = [...select]
  for (const [key, value] of params) {
    if (key === 'select' || key === 'limit' || key === 'offset') continue
    if (key === 'order') { used.push(...value.split(',').map((o) => o.split('.')[0])); continue }
    used.push(key)
  }
  const closed = used.find((c) => !open.has(c))
  return closed ? `permission denied for column ${closed} of table ${table}` : null
}

// Адрес шлюз и PostgREST должны читать одинаково — иначе проверки прав и колонок видят не тот запрос, что уйдёт в базу. → текст отказа | null.
//   «;» — для PostgREST тоже разделитель параметров, для URLSearchParams — нет;
//   «#» — построитель адреса к PostgREST (new URL) считает всё дальше якорем и отрезает: пропал бы, например, select, и ушли бы все колонки;
//   «\» — PostgREST читает «"og\rn"» как имя ogrn, проверки по словам его не находят. Запрещена там, где стоят имена: в названии параметра,
//   order, columns и on_conflict. В значениях условий это обычный символ;
//   байт NUL — PostgREST обрезает на нём любое имя (trimNullChars: «ogrn%00zz» уходит в базу как ogrn). Запрещён в любом имени и значении;
//   неразобранный хвост — PostgREST разбирает параметр без требования конца строки: «select=,id» он читает пустым списком и делает «SELECT *»,
//   у or / and и ключа фильтра отбрасывает остаток (на PATCH и DELETE это больше строк). select, columns, on_conflict, ключи всех параметров,
//   or / and и «not.in.(…)» обязаны разбираться целиком (src/lib/postgrestSyntax.js);
//   параметр без «=» — PostgREST его выбрасывает («?id.eq.1» на DELETE — это все строки); «?» в начале строки параметров он читает частью имени.
// Построитель запросов портала кодирует «;», «#» и «?» как %3B, %23 и %3F и всегда ставит «=».
// Число параметров и связей ограничено: проверки колонок сопоставляют каждую связь с параметрами, а процесс один. Пределы — на порядок
// выше запросов портала (до 9 связей и полутора десятков параметров).
export const MAX_QUERY_PARAMS = 200
export const MAX_SELECT_RELATIONS = 100
const NAME_VALUES = new Set(['order', 'columns', 'on_conflict'])
export function addressProblem(rawQuery) {
  for (const ch of [';', '#']) if (rawQuery.includes(ch)) return `Недопустимый символ «${ch}» в параметрах запроса`
  if (rawQuery.startsWith('?')) return 'Лишний символ «?» перед параметрами запроса'
  if (rawQuery.split('&').some((part) => part !== '' && !part.includes('='))) return 'Параметр запроса без «=»'
  const pairs = [...new URLSearchParams(rawQuery)]
  if (pairs.length > MAX_QUERY_PARAMS) return `Слишком много параметров запроса (больше ${MAX_QUERY_PARAMS})`
  // Скобка в select — связь (или count()); считаются все параметры select.
  const relations = pairs.reduce((sum, [key, value]) => (key === 'select' ? sum + value.split('(').length - 1 : sum), 0)
  if (relations > MAX_SELECT_RELATIONS) return `Слишком много связей в select (больше ${MAX_SELECT_RELATIONS})`
  for (const [key, value] of pairs) {
    if (key.includes('\0') || value.includes('\0')) return 'Недопустимый байт NUL в параметрах запроса'
    if (key.includes('\\') || (NAME_VALUES.has(key.split('.').pop()) && value.includes('\\'))) return 'Недопустимый символ «\\» в именах параметров запроса'
    const part = unparsedParam(key, value)
    if (part) return `Параметр ${part} не разбирается целиком`
  }
  return null
}

// Что PostgREST прочитал бы не целиком. → «select» | «columns» | … | null. Имена из запроса в текст отказа не попадают.
function unparsedParam(key, value) {
  let part = 'select'
  try {
    if (key === 'select') { selectSyntax(value); return null }
    if (key === 'columns' || key === 'on_conflict') { part = key; columnNames(value); return null }
    const last = key.split('.').pop()
    if (last === 'and' || last === 'or') {
      part = 'or / and'
      const { op } = logicPath(key)
      if (!/^[ \t]*\(/.test(value)) return part
      logicFields(`${op}${value}`)
      return null
    }
    part = 'запроса (имя)'
    treePath(key)
    if (last !== 'order' && last !== 'limit' && last !== 'offset' && value.startsWith('not.in.')) { part = 'not.in'; listValue(value) }
    return null
  } catch {
    return part
  }
}

// Ключ где-нибудь в JSON-тексте (на любой глубине, и повторный) содержит \u0000? Разбор идёт по строковым литералам самого текста:
// JSON.parse из повторных ключей оставил бы последний и не показал остальное.
function jsonKeyHasNul(text) {
  for (let i = text.indexOf('"'); i !== -1; i = text.indexOf('"', i + 1)) {
    let nul = false
    let j = i + 1
    for (; j < text.length && text[j] !== '"'; j += 1) {
      if (text[j] !== '\\') continue
      if (text.startsWith('u0000', j + 1)) nul = true
      j += 1
    }
    if (nul) {
      let k = j + 1
      while (/\s/.test(text[k] || '')) k += 1
      if (text[k] === ':') return true
    }
    i = j
  }
  return false
}

// Тело записи или аргументов функции: имя колонки или параметра с NUL PostgREST обрезал бы на нём («ogrn\u0000» записался бы в ogrn).
// Ключ с \u0000 в JSON, байт 0x00 в любом виде тела, «%00» в форме. → текст отказа | null.
export function nulProblem(body, contentType = '') {
  if (!body || body.length === 0) return null
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body))
  const form = String(contentType).split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded'
  if (buf.includes(0) || (form && buf.includes('%00')) || (buf.includes('\\u0000') && jsonKeyHasNul(buf.toString('utf8')))) {
    return 'Недопустимый байт NUL в теле запроса'
  }
  return null
}

// Защищённая колонка как поле условия or / and. Поле PostgREST читает после «(» или «,» и перед «.» или «->» — как бы ни стояли вокруг
// кавычки, фигурные скобки и пробелы. guardQuery делит условие по кавычкам и скобкам иначе, чем PostgREST («a",ogrn.eq.1,b"», «and (…)»),
// поэтому здесь — независимый поиск по всем таким местам; лишнее совпадение внутри значения — отказ. Условие без пути — о верхней таблице,
// с путём связи — о любой защищённой из select. → «таблица (условие по колонке имя)» | null.
export function logicColumnProblem(protectedColumns, { kind, name, params }) {
  const root = kind === 'table' ? name : null
  let related // связи из select — разбираются один раз, а не на каждое условие
  for (const [key, value] of params) {
    const path = key.split('.')
    if (!['or', 'and'].includes(path.pop())) continue
    const targets = path.some((s) => s !== 'not') ? (related ??= embeddedRelations(params.get('select'))) : root ? [root] : []
    const fields = [...value.replace(/\\(.)/gs, '$1').matchAll(/[(,]\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*(?=\.|->)/g)].map((m) => m[1].toLowerCase())
    for (const target of targets) {
      const hit = fields.find((f) => protectedColumns.tables.get(target.toLowerCase())?.protected.has(f))
      if (hit) return `${target} (условие по колонке ${hit})`
    }
  }
  return null
}

// Решение по списку: null — можно; иначе { status, body } отказа в виде PostgREST.
export function decide(allow, role, method, kind, name, { select = '', prefer = '' } = {}) {
  const deny = (what) => ({ status: role === 'anon' ? 401 : 403, body: pgError('42501', `permission denied for ${what}`) })
  if (kind === 'rpc') {
    if (!Object.hasOwn(allow.rpc, name)) {
      return { status: 404, body: pgError('PGRST202', `Could not find the function public.${name} in the schema cache`) }
    }
    if (!allow.rpc[name].includes(role)) return deny(`function ${name}`)
  } else {
    if (!Object.hasOwn(allow.tables, name)) {
      return { status: 404, body: pgError('PGRST205', `Could not find the table 'public.${name}' in the schema cache`) }
    }
    const actions = allow.tables[name][role] || []
    // Вставка «с заменой при совпадении» меняет существующие строки; ответ со строками требует чтения.
    for (const action of neededActions(method, prefer, select)) if (!actions.includes(action)) return deny(`table ${name}`)
  }
  let related
  try {
    related = embeddedRelations(select)
  } catch (err) {
    return { status: 400, body: pgError('PGRST100', `select: ${err.message}`) }
  }
  for (const rel of related) {
    if (!(allow.tables[rel]?.[role] || []).includes('select')) return deny(`table ${rel}`)
  }
  return null
}

// Проверка токена входа через Supabase с памятью на минуту: без неё каждый запрос к данным
// превращался бы ещё и в запрос к Supabase. Нужна, только если секрет подписи на сервере не задан.
export function createRemoteVerifier({ getUser, ttlMs = 60_000, maxEntries = 2000, now = Date.now }) {
  const cache = new Map()
  return async function verify(token) {
    const key = createHash('sha256').update(token).digest('hex')
    const hit = cache.get(key)
    if (hit && now() - hit.at < ttlMs) return hit.user
    const user = await getUser(token)
    if (!user) return null
    cache.delete(key)
    cache.set(key, { user: { id: user.id, email: user.email || '' }, at: now() })
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value)
    return cache.get(key).user
  }
}

export function createInternalTokens({ secret, dbRole }) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('osp-api: внутренний секрет шлюза (OSP_PGRST_JWT_SECRET) короче 32 символов')
  if (!IDENT.test(dbRole || '')) throw new Error('osp-api: не задана учётка базы для PostgREST (OSP_PGRST_DB_ROLE)')
  const key = new TextEncoder().encode(secret)
  // role — учётка базы, под которой PostgREST выполняет запрос (она одна); кто пользователь на самом
  // деле — в osp_role: по нему база применяет правила (auth.role(), migration/target/compat/auth.sql).
  return (who) => new SignJWT({
    role: dbRole,
    osp_role: who.role,
    ...(who.user ? { sub: who.user.id, email: who.user.email || '' } : {}),
  }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuedAt().setExpirationTime(`${INTERNAL_TOKEN_TTL_S}s`).sign(key)
}

export function registerDbGateway(app, ctx) {
  const { config, verifyUserToken, allow, mint } = ctx
  const sectionMap = ctx.sectionMap || SECTION_MAP
  const contractorAllow = ctx.contractorAllow || CONTRACTOR_ALLOW
  const protectedColumns = ctx.protectedColumns || PROTECTED_COLUMNS
  // Имена таблиц и представлений шлюза: вложение с другим именем (колонка-ключ, функция) PostgREST тоже принимает за связь — проверка колонок его не пропускает.
  const relations = new Set(Object.keys(allow?.tables || {}))
  // Режимы (src/config.js, parseSecurity): запись — enforce, справочное чтение — log первую неделю, чувствительное — всегда enforce.
  const modes = {
    write: ctx.security?.dbSectionsWrite || 'enforce',
    readReference: ctx.security?.dbSectionsReadReference || 'log',
  }

  // Права разделов вошедшего (не анонима): null — можно; иначе отказ. Решение по колонкам тела — в request.dbCall.bodyColumns.
  const sectionsCheck = async (request, who, { method, kind, name, params, prefer }) => {
    if (!ctx.sectionRights) return { status: 503, body: pgError('OSP_RIGHTS_UNAVAILABLE', 'Проверка прав недоступна — повторите позже') }
    let rights
    try {
      rights = await ctx.sectionRights.get(who.user.id)
    } catch (err) {
      request.log.error({ code: err?.code || err?.name }, 'db gateway rights')
      return { status: 503, body: pgError('OSP_RIGHTS_UNAVAILABLE', 'Проверка прав недоступна — повторите позже') }
    }
    if (!rights) return { status: 403, body: pgError('42501', 'permission denied: нет учётной записи портала') }
    const select = params.get('select') || ''
    if (rights.contractor) {
      // Подрядчик — дальше и профиль недоверенного (форма запроса, лимиты, тело), как у учётки с регистрации.
      who.contractor = true
      return decide(contractorAllow, 'authenticated', method, kind, name, { select, prefer })
    }
    if (!rights.employee) return { status: 403, body: pgError('42501', 'permission denied: учётка не одобрена или заблокирована') }
    const res = decideSections(sectionMap, rights, {
      kind, name, method, actions: kind === 'rpc' ? [] : neededActions(method, prefer, select), select, params, modes,
    })
    if (res.error) return { status: 400, body: pgError('PGRST100', res.error) }
    for (const d of res.denied) {
      // Пробный режим: запрос проходит, в журнал — что было бы отказом (без почты: ключ роли и правило).
      if (d.mode === 'log') { request.log.warn({ db: d.what, role: rights.role, rule: d.rule }, 'db section would deny'); continue }
      return { status: 403, body: pgError('42501', `permission denied: ${d.what}`) }
    }
    request.sectionBody = res.bodyColumns ? { columns: res.bodyColumns, mode: res.bodyColumns.mode, role: rights.role, table: name } : null
    return null
  }
  // Служебный ключ: только карта разделов по правилам его профиля.
  const keySectionsCheck = (request, profile, { method, kind, name, params, prefer }) => {
    const select = params.get('select') || ''
    const res = decideSections(sectionMap, profile.rights, {
      kind, name, method, actions: kind === 'rpc' ? [] : neededActions(method, prefer, select), select, params, modes: profile.modes,
    })
    if (res.error) return { status: 400, body: pgError('PGRST100', res.error) }
    if (res.denied.length) {
      request.serviceCall.reason = 'forbidden_resource'
      return { status: 403, body: pgError('42501', `permission denied: ${res.denied[0].what} (ключ API ${profile.title})`) }
    }
    request.sectionBody = res.bodyColumns ? { columns: res.bodyColumns, mode: res.bodyColumns.mode, role: profile.rights.role, table: name } : null
    return null
  }
  // По сети или по сокету в общем томе (src/lib/upstreamFetch.js).
  const target = parseUpstream(config.dbGateway?.upstream)
  const upstream = target?.base || ''
  const fetchImpl = ctx.fetch || upstreamFetch(target)

  // Барьер записи — общий с маршрутом файлов (src/lib/writeBarrier.js).
  const isReadOnly = ctx.isReadOnly || (() => false)

  const send = (reply, status, body) => reply.code(status).type('application/json; charset=utf-8').send(body)

  // Отказ по защищённой колонке: аноним — 401, вошедший — 403, код PostgREST. В журнал — что отказано (без значений и почты).
  const denyProtected = (request, reply, who, what) => {
    request.log.warn({ db: what, role: who.role }, 'db protected column denied')
    // Вызов служебного ключа с отказом по колонке в журнале ключа — с причиной, как отказ карты разделов.
    if (request.serviceCall) request.serviceCall.reason = 'forbidden_resource'
    return send(reply, who.role === 'anon' ? 401 : 403, pgError('42501', `permission denied: ${what}`))
  }

  // Клиент закрыл соединение раньше, чем запрос ушёл в базу: занятое место отдаётся сразу («close» уже был и не повторится), запрос не
  // выполняется (так же — src/lib/counterpartiesGuard.js). Обрыв после начала fetch это не покрывает: место освобождается по «close», а
  // запрос в базе продолжается, поэтому запросов к базе может быть больше предела одновременных.
  const clientGone = (reply, release) => {
    release()
    return send(reply, 499, pgError('OSP_CLIENT_CLOSED', 'Клиент закрыл соединение до ответа'))
  }

  // Всё, что решается без тела, — до его чтения: запрос, которому нельзя, не занимает память службы (тело до 50 МБ).
  const admit = async (request, reply) => {
    // Шлюз не настроен (данные ещё в Supabase): маршрут есть, но закрыт.
    if (!ctx.gatewayOn) return send(reply, 503, pgError('OSP_GATEWAY_OFF', 'Шлюз данных не настроен'))
    // Всё после первого «?» — строка параметров: split('?', 2) отбросил бы хвост после второго «?», а с ним, например, фильтр у DELETE.
    const mark = request.raw.url.indexOf('?')
    const rawPath = mark === -1 ? request.raw.url : request.raw.url.slice(0, mark)
    const rawQuery = mark === -1 ? '' : request.raw.url.slice(mark + 1)
    const unreadable = addressProblem(rawQuery)
    if (unreadable) return send(reply, 400, pgError('PGRST100', unreadable))
    const parts = rawPath.slice('/api/db/'.length).split('/')
    const kind = parts.length === 2 && parts[0] === 'rpc' ? 'rpc' : parts.length === 1 ? 'table' : null
    const name = kind === 'rpc' ? parts[1] : parts[0]
    if (!kind || !IDENT.test(name || '')) return send(reply, 404, pgError('PGRST125', 'Invalid path specified in request URL'))
    const method = request.method
    if (kind === 'rpc' && method !== 'POST' && method !== 'GET' && method !== 'HEAD') {
      return send(reply, 405, pgError('PGRST101', 'Only GET and POST verbs are allowed for rpc'))
    }

    // 1. Кто это.
    let who = { role: 'anon' }
    if (hasKeyHeader(request)) {
      // Служебный ключ: вход пользователя не смешивается с ключом.
      if (request.headers.authorization) return send(reply, 400, pgError('OSP_API_KEY_AUTH', SERVICE_TEXT.both))
      if (!ctx.serviceApi) return send(reply.header('retry-after', '60'), 503, pgError('OSP_UNAVAILABLE', SERVICE_TEXT.off))
      const r = await ctx.serviceApi.admit(request)
      request.serviceCall = { key: r.key || null, profile: r.profile || null, resource: `${kind === 'rpc' ? 'rpc/' : ''}${name}`, reason: r.ok ? null : r.reason || null }
      if (!r.ok) {
        if (r.retryAfter) reply.header('retry-after', String(r.retryAfter))
        return send(reply, r.status, pgError(r.code, r.message))
      }
      reply.raw.once('close', r.release)
      request.serviceCall.release = r.release
      // Клиент мог уйти, пока проверялся ключ: «close» уже был, второго не будет.
      if (reply.raw.destroyed) return clientGone(reply, r.release)
      who = { role: 'service_role', apiKey: r.key, apiProfile: r.profile }
    } else if (ctx.principal) {
      const p = await ctx.principal.resolve(request)
      if (p.kind === 'error') {
        if (p.clear) clearSessionCookies(reply)
        return send(reply, p.status, pgError(p.code, p.message))
      }
      if (p.kind === 'user') {
        if (p.session) {
          if (p.session.mustChange) return send(reply, 403, pgError('OSP_PASSWORD_CHANGE_REQUIRED', 'Смените временный пароль'))
          const bad = csrfProblem(request, p, ctx.config.auth?.publicOrigin)
          if (bad) return send(reply, 403, pgError('OSP_CSRF', bad))
        }
        who = { role: 'authenticated', user: p.user, selfRegistered: p.roleRow?.self_registered === true }
      }
    } else if (request.headers.authorization) {
      // Неверный токен — та же цена, что запрос без входа (проверка у Supabase): лимит неверных токенов по адресу.
      const failLimit = ctx.limiters?.authFail
      if (failLimit?.blocked(request.ip)) {
        return send(reply.header('retry-after', '60'), 429, pgError('OSP_RATE_LIMIT', 'Слишком много запросов — повторите через минуту'))
      }
      const token = bearerToken(request.headers.authorization)
      const user = token ? await verifyUserToken(token) : null
      if (!user) {
        failLimit?.take(request.ip)
        return send(reply, 401, pgError('PGRST301', 'JWT expired or invalid'))
      }
      who = { role: 'authenticated', user }
    }
    // Без входа — лимит по адресу: вошедшие из одного офиса под него не попадают.
    if (who.role === 'anon' && ctx.limiters?.dbAnon && !ctx.limiters.dbAnon.take(request.ip)) {
      return send(reply.header('retry-after', '60'), 429, pgError('OSP_RATE_LIMIT', 'Слишком много запросов — повторите через минуту'))
    }

    // 2. Что можно.
    const params = new URLSearchParams(rawQuery)
    const prefer = String(request.headers.prefer || '')
    // Ключ проходит список allow.json как вошедший: дальше его режет карта разделов по правилам ключа.
    const denied = decide(allow, who.apiKey ? 'authenticated' : who.role, method, kind, name, { select: params.get('select') || '', prefer })
      // Учётка с регистрации: тот же разбор (и связанных таблиц в select), но по её короткому списку.
      || (who.selfRegistered ? decide(SELF_REGISTERED_ALLOW, who.role, method, kind, name, { select: params.get('select') || '', prefer }) : null)
    if (denied) return send(reply, denied.status, denied.body)
    // Защищённые колонки — для всех ролей, до прав разделов; «*» у защищённых таблиц здесь же переписывается (адрес уйдёт в PostgREST уже таким).
    const guard = guardQuery(protectedColumns, { kind, name, method, rawQuery, prefer, relations })
    if (guard.error) return send(reply, 400, pgError('PGRST100', guard.error))
    if (guard.denied) return denyProtected(request, reply, who, guard.denied)
    const hidden = logicColumnProblem(protectedColumns, { kind, name, params })
    if (hidden) return denyProtected(request, reply, who, hidden)
    if (who.role === 'authenticated') {
      const stop = await sectionsCheck(request, who, { method, kind, name, params, prefer })
      if (stop) return send(reply, stop.status, stop.body)
    } else if (who.apiKey) {
      const stop = keySectionsCheck(request, who.apiProfile, { method, kind, name, params, prefer })
      if (stop) return send(reply, stop.status, stop.body)
    }
    // Подрядчик от администратора (не с регистрации): свой лимит и свой общий предел одновременных запросов.
    const managedContractor = Boolean(who.contractor) && !who.selfRegistered
    const restricted = who.role === 'anon' || who.selfRegistered || managedContractor
    if (restricted) {
      const problem = restrictedQueryProblem(params)
      if (problem) return send(reply, 400, pgError('PGRST100', problem))
    }
    // Подрядчик читает из таблиц со списком колонок (readColumns) только их.
    if (who.contractor && kind === 'table') {
      const closed = contractorReadColumnsProblem(contractorAllow, name, params)
      if (closed) return send(reply, 403, pgError('42501', closed))
    }
    if (who.selfRegistered || managedContractor) {
      const rate = who.selfRegistered ? ctx.limiters?.dbSelf : ctx.limiters?.dbContractor
      if (rate && !rate.take(who.user.id)) {
        return send(reply.header('retry-after', '60'), 429, pgError('OSP_RATE_LIMIT', 'Слишком много запросов — повторите через минуту'))
      }
      // Тело только с объявленной длиной и не больше предела: потоковое тело на 50 МБ этой учётке ни к чему.
      const length = request.headers['content-length']
      if (request.headers['transfer-encoding'] || (length !== undefined && !(Number(length) <= SELF_REGISTERED_BODY_LIMIT))) {
        return send(reply, 413, pgError('PGRST413', 'Слишком большой запрос'))
      }
    }

    // 4. Барьер записи: читать можно, менять — нет (вызов функции — тоже возможное изменение).
    if (isReadOnly() && (kind === 'rpc' ? method === 'POST' : method !== 'GET' && method !== 'HEAD')) {
      return send(reply, 503, pgError(READONLY_CODE, READONLY_TEXT))
    }
    // Одновременные запросы и память под тела — последней проверкой: отказу выше место занимать незачем.
    // Освобождение — при закрытии соединения ('close' бывает и после ответа, и при обрыве клиентом: onResponse при обрыве
    // не вызывается, и места оставались бы занятыми до перезапуска службы) и в onResponse; освободить дважды нельзя.
    const releases = []
    const releaseAll = () => { while (releases.length) releases.pop()() }
    const busy = (text) => {
      releaseAll()
      return send(reply.header('retry-after', '5'), 429, pgError('OSP_RATE_LIMIT', text))
    }
    if (restricted && ctx.limiters?.dbRestrictedKey) {
      const own = ctx.limiters.dbRestrictedKey.acquire(who.user?.id || request.ip)
      if (!own) return busy('Слишком много одновременных запросов — повторите через несколько секунд')
      releases.push(own)
      const total = (managedContractor && ctx.limiters.dbContractorTotal) || ctx.limiters.dbRestrictedTotal
      const all = total.acquire('all')
      if (!all) return busy('Слишком много одновременных запросов — повторите через несколько секунд')
      releases.push(all)
    }
    // Большое тело держится в памяти целиком: одно на пользователя (без входа — на адрес) и всего не больше бюджета.
    // Тело без объявленной длины считается самым большим из допустимых.
    if (method !== 'GET' && method !== 'HEAD' && ctx.limiters?.dbBodyBudget) {
      const declared = request.headers['content-length']
      const size = declared !== undefined ? Number(declared) || 0 : request.headers['transfer-encoding'] ? GATEWAY_BODY_LIMIT : 0
      if (size > (ctx.limiters.dbLargeBodyBytes || 0)) {
        const one = ctx.limiters.dbLargeBodyKey.acquire(who.user?.id || (who.apiKey ? `key:${who.apiKey.id}` : request.ip))
        if (!one) return busy('Предыдущая большая загрузка ещё идёт — повторите через несколько секунд')
        releases.push(one)
        const bytes = ctx.limiters.dbBodyBudget.acquire(Math.min(size, GATEWAY_BODY_LIMIT))
        if (!bytes) return busy('Сервер занят загрузкой больших данных — повторите через несколько секунд')
        releases.push(bytes)
      }
    }
    if (releases.length) {
      reply.raw.once('close', releaseAll)
      // Клиент мог уйти во время проверки входа и прав (await выше): тогда «close» уже был. Подписка и эта проверка — без await между ними.
      if (reply.raw.destroyed) return clientGone(reply, releaseAll)
    }
    request.dbCall = { kind, name, rawQuery: guard.rawQuery, who, bodyColumns: request.sectionBody || null, release: releases.length ? releaseAll : null }
  }

  const handler = async (request, reply) => {
    const { kind, name, rawQuery, who } = request.dbCall
    const method = request.method

    // Имена с NUL — для любой таблицы и функции, до всех проверок ключей тела.
    const nul = nulProblem(request.body, request.headers['content-type'] || '')
    if (nul) return send(reply, 400, pgError('PGRST102', nul))

    // Ключи тела у защищённой таблицы (объект или любой элемент массива) — только колонки из перечня; для любой роли.
    const bodyProblem = guardBody(protectedColumns, { kind, name, method, body: request.body, contentType: request.headers['content-type'] || '' })
    if (bodyProblem) return denyProtected(request, reply, who, `${name} (${bodyProblem})`)

    // Запись, разрешённая только частью колонок (правило раздела с columns): ключи тела — из разрешённых.
    const bc = request.dbCall.bodyColumns
    if (bc) {
      const problem = bodyColumnsProblem(request.body, bc.columns)
      if (problem) {
        if (bc.mode === 'log') request.log.warn({ db: `${bc.table} (${problem})`, role: bc.role }, 'db section would deny')
        else return send(reply, 403, pgError('42501', `permission denied: ${bc.table} (${problem})`))
      }
    }

    // Действия, которым нужно что-то сверх базы (учётки во входе Supabase) — до запроса.
    if (ctx.beforeGateway) {
      const stop = await ctx.beforeGateway({ kind, name, who, request })
      if (stop) return send(reply, stop.status, stop.body)
    }

    // Номер договора: занятый не записывается. Дальше до ответа PostgREST номер держится за этим запросом (numberHold).
    let numberHold = null
    if (ctx.contractNumbers && kind === 'table' && !who.contractor && writesContractNumber(name, method)) {
      let rights = who.apiProfile?.rights || null
      if (who.user) {
        try {
          rights = await ctx.sectionRights.get(who.user.id)
        } catch (err) {
          request.log.error({ code: err?.code || err?.name }, 'db gateway rights')
          return send(reply, 503, pgError('OSP_RIGHTS_UNAVAILABLE', 'Проверка прав недоступна — повторите позже'))
        }
      }
      const checked = await ctx.contractNumbers.guard({
        who: who.user ? { userId: who.user.id, email: who.user.email || '' } : null, rights,
        name, method, params: new URLSearchParams(rawQuery), body: request.body, log: request.log,
        contentType: request.headers['content-type'] || '', prefer: String(request.headers.prefer || ''),
      })
      if (checked?.refusal) return send(reply, checked.refusal.status, checked.refusal.body)
      numberHold = checked?.release || null
    }

    // 3. Запрос в PostgREST — со своим токеном.
    const hasBody = method !== 'GET' && method !== 'HEAD' && request.body && request.body.length > 0
    let res
    try {
      const headers = { authorization: `Bearer ${await mint(who)}` }
      for (const h of REQUEST_HEADERS) if (request.headers[h]) headers[h] = request.headers[h]
      res = await fetchImpl(`${upstream}/${kind === 'rpc' ? 'rpc/' : ''}${name}${rawQuery ? `?${rawQuery}` : ''}`, {
        method, headers, body: hasBody ? request.body : undefined, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      })
    } catch (err) {
      request.log.error({ route: GATEWAY_URL, msg: String(err?.cause?.code || err?.name || err).slice(0, 80) }, 'db gateway upstream')
      return send(reply, 503, pgError('PGRST000', 'Сервис данных временно недоступен, повторите запрос'))
    } finally {
      // Ответ пришёл — запись закончена (или её не было), номер свободен для следующего запроса.
      numberHold?.()
    }
    reply.code(res.status)
    for (const h of RESPONSE_HEADERS) {
      const value = res.headers.get(h)
      if (value) reply.header(h, value)
    }
    // Ответ — потоком: страница реестра и сравнение КП бывают в мегабайты, а копить их в памяти службы незачем.
    // Клиент ушёл — поток закрывается, и запрос к PostgREST снимается вместе с ним.
    if (method === 'HEAD' || !res.body) return reply.send('')
    return reply.send(Readable.fromWeb(res.body))
  }

  // Свой разбор тела: запрос передаётся в PostgREST как есть, байт в байт.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: GATEWAY_BODY_LIMIT }, (req, body, done) => done(null, body))
    scope.decorateRequest('dbCall', null)
    scope.decorateRequest('sectionBody', null)
    if (!scope.hasRequestDecorator('serviceCall')) scope.decorateRequest('serviceCall', null)
    scope.route({
      method: GATEWAY_METHODS,
      url: GATEWAY_URL,
      bodyLimit: GATEWAY_BODY_LIMIT,
      config: { access: access.open(GATEWAY_REASON) },
      onRequest: admit,
      onResponse: async (request, reply) => {
        request.dbCall?.release?.()
        const call = request.serviceCall
        if (call) {
          call.release?.()
          ctx.serviceApi?.log(request, reply, call)
        }
      },
      handler,
    })
  })
}
