// Клиент Supabase в памяти браузера для стенда карточки тендера.
// Реализует ровно те части PostgREST-построителя, которые использует карточка:
// select (с count/head), eq/in/is, gt/gte/lt/lte, or (логическое дерево: eq, in, is, not., and/or), order, range/limit, single/maybeSingle,
// insert/upsert/update/delete с .select(). Встраивания (objects(name)…) по умолчанию не
// разбираются — нужные поля заранее лежат в данных. Каждый запрос ждёт
// искусственную «сетевую» задержку и учитывается в window.__supabaseStats.
// window.__fakeRelations[таблица] = { ключ: { table, column } } — связи, которые выборка из этой таблицы встраивает сама, как
// PostgREST: «objects(id, name)», «responsible:contacts!колонка(full_name)»; column — ссылка строки на id связанной. Ответ такой
// таблицы — только названные в списке поля (забытой колонки в нём нет); поле, уже лежащее в строке под ключом связи, не меняется.
// window.__fakeTriggers[таблица](строка, прежняя) — подмена триггера «до записи» (расчёт в базе); триггер может отклонить запись, бросив
// ошибку с кодом (new Error + { code, hint }): ответ — { data: null, error: { code, message, hint } }, строка остаётся прежней (как RAISE
// EXCEPTION в базе: 40001 «строку изменили», 23514 «проверка»);
// window.__fakeErrors[таблица] — ответ ошибкой на любой запрос к таблице (например, «таблицы нет»).
// window.__fakeHold({ table, op, cols, filters, payload, patch }) → { delay?, wait?, after?, error?, stale? } — задержать (wait — обещание теста: ответ ждёт его,
// без фиксированных пауз) или уронить отдельный запрос
// (например, одну из двух частей очереди «Проверки КП»); stale — выборка со строками на момент запроса; payload / patch —
// что пишется (уникальность по вычисляемому ключу, как индекс базы).
// ?maxRows=N — потолок строк на ответ, как PGRST_DB_MAX_ROWS у PostgREST (у Supabase и шлюза — 1000): выборка без
// страниц получает первые N строк, count — по-прежнему все.
// window.__fakeMissingColumns[таблица] — колонок ещё нет (миграция не применена): выборка, где они названы (в списке полей
// или в условии), отвечает 42703, как PostgREST. window.__fakeMissingWrites — таблицы, у которых и запись (insert / upsert / update),
// где названа такая колонка (даже со значением null), отвечает PGRST204 целиком, как PostgREST (09.12.2026, смета КП / ПЗ;
// у остальных стендов запись не проверяется, как раньше).
// window.__fakeMissingEmbeds[таблица] — связей ещё нет (встраивание alias:таблица!колонка(*)): выборка, где колонка
// названа, отвечает PGRST200, как PostgREST.
// window.__fakeUnique[таблица] — колонки уникального ключа: вставка дубля отвечает 23505, как база.
// window.__fakeAfter[таблица](op, строка, прежняя) — триггер «после записи» (журнал расценок).
// window.__fakeDefaults[таблица] — значения по умолчанию столбцов (DEFAULT базы): вставка без ключа получает значение, вставка с явным
// null — остаётся null (так PostgREST отличает «ключа нет» от null; так у tender_work_* версия строки).
// window.__fakeNotNull — таблицы, у которых .not(колонка, 'is', null) отбирает строки (у остальных .not() по-прежнему
// пропускается: от этого зависят другие стенды); нужно подвкладкам «Договорных расценок (Larix)».
// window.__fakeTouch(таблица) — строки таблицы тест поменял прямо в __fakeDb после того, как страница её уже читала
// (правка «в другом разделе»): выборки перестают отдавать прежний ответ, как после записи через API.
// window.__fakeGenerated[таблица](строка) — вычисляемые колонки (GENERATED): считаются до проверки ключа.
// window.__fakeFiles[s3_key] — содержимое файла (data: URL): хранилище отдаёт его по ссылке на скачивание;
// window.__fakeFileRequests — какие файлы запрашивали; window.__fakeS3Actions — все вызовы s3-presign ({ action, s3_key }).
// window.__fakeRpc[имя](аргументы) → { data, error } — функции базы (db.rpc); функции нет — пустой ответ, как
// раньше. Вызов учитывается в window.__supabaseStats как { table: 'rpc:<имя>', op: 'rpc' }. Набор строк (массив в data)
// можно упорядочить и читать страницами — .order / .range / .limit, как у PostgREST (fetchAllRows по функции).
// Загрузка файла (s3-presign upload → PUT по ссылке): ссылка ведёт в «хранилище» стенда — PUT перехватывается здесь,
// файл ложится в window.__fakeFiles[s3_key] (data: URL) и отдаётся потом по ссылке на скачивание;
// window.__fakeUploads — что загружали ({ s3_key, size, type }).
// window.__fakeRemoteFiles = true — ссылка на скачивание ведёт в «хранилище» на другом домене, как настоящая (переход
// по ней увёл бы страницу или открыл вкладку), байты отдаёт fetch стенда; 'missing' — хранилище отвечает 404.
// window.__fakeFileDelay — задержка ответа хранилища, мс (fetch с signal её прерывает, как настоящий); с ней window.__fakeFileMaxInFlight —
// сколько файлов скачивалось одновременно (больше всего).
const LATENCY_MS = Number(new URLSearchParams(window.location.search).get('latency') || 120)
const MAX_ROWS = Number(new URLSearchParams(window.location.search).get('maxRows') || 0)
const FAKE_S3 = 'https://fake-s3.invalid/'
const realFetch = window.fetch.bind(window)
window.fetch = async (url, init = {}) => {
  const href = String(url?.url || url)
  if (!href.startsWith(FAKE_S3)) return realFetch(url, init)
  const key = decodeURIComponent(href.slice(FAKE_S3.length))
  if ((init.method || 'GET').toUpperCase() === 'PUT') {
    const blob = init.body instanceof Blob ? init.body : new Blob([init.body ?? ''])
    const dataUrl = await new Promise((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result)
      r.readAsDataURL(blob)
    })
    window.__fakeFiles = { ...(window.__fakeFiles || {}), [key]: dataUrl }
    ;(window.__fakeUploads ||= []).push({ s3_key: key, size: blob.size, type: blob.type })
    return new Response(null, { status: 200 })
  }
  if (window.__fakeFileDelay) {
    window.__fakeFileInFlight = (window.__fakeFileInFlight || 0) + 1
    window.__fakeFileMaxInFlight = Math.max(window.__fakeFileMaxInFlight || 0, window.__fakeFileInFlight)
    try {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, window.__fakeFileDelay)
        init.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Скачивание отменено', 'AbortError')) })
      })
    } finally {
      window.__fakeFileInFlight -= 1
    }
  }
  if (window.__fakeRemoteFiles !== 'missing' && window.__fakeFiles?.[key]) return realFetch(window.__fakeFiles[key])
  return new Response(null, { status: 404 })
}

// Отправка файла в хранилище идёт через XMLHttpRequest (src/api/storagePut.js — ход и сторож): запрос на хранилище стенда
// отдаётся тому же window.fetch выше (и подмене теста поверх него — отказ «битому» файлу). window.__fakeUploadSteps = N — ход
// приходит N шагами по window.__fakeUploadStepMs (по умолчанию 150 мс): виден на кнопке «Файл 1 из 3 · 50 %».
{
  const xhrOpen = XMLHttpRequest.prototype.open
  const xhrHeader = XMLHttpRequest.prototype.setRequestHeader
  const xhrSend = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__fakeS3 = String(url).startsWith(FAKE_S3) ? { method, url: String(url), headers: {} } : null
    if (!this.__fakeS3) return xhrOpen.call(this, method, url, ...rest)
  }
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (!this.__fakeS3) return xhrHeader.call(this, name, value)
    this.__fakeS3.headers[name] = value
  }
  XMLHttpRequest.prototype.send = function (body) {
    const fake = this.__fakeS3
    if (!fake) return xhrSend.call(this, body)
    const size = Number(body?.size) || 0
    const steps = Number(window.__fakeUploadSteps) || 0
    const stepMs = Number(window.__fakeUploadStepMs) || 150
    ;(async () => {
      for (let i = 1; i < steps; i++) {
        await new Promise((r) => setTimeout(r, stepMs))
        this.upload.onprogress?.({ loaded: Math.round((size * i) / steps), total: size, lengthComputable: true })
      }
      const res = await window.fetch(fake.url, { method: fake.method, headers: fake.headers, body })
      this.upload.onprogress?.({ loaded: size, total: size, lengthComputable: true })
      Object.defineProperty(this, 'status', { value: res.status, configurable: true })
      Object.defineProperty(this, 'statusText', { value: res.statusText, configurable: true })
      this.onload?.()
    })().catch(() => this.onerror?.())
  }
}

const db = window.__fakeDb
const stats = window.__supabaseStats = { requests: [], active: 0, maxActive: 0 }

const channels = new Set()
window.__realtime = {
  emit(table, payload) {
    for (const channel of channels) for (const h of channel.handlers) if (h.table === table) h.handler(payload)
  },
  subscriptions: () => [...channels].flatMap((c) => c.handlers.map((h) => h.table)),
}

const uuid = () => crypto.randomUUID()
const sortedCache = new Map()
const versions = {}
const touch = (table) => { versions[table] = (versions[table] || 0) + 1 }
window.__fakeTouch = (table) => { touch(table); sortedCache.clear() }
const tableRows = (name) => (db[name] ||= [])

// Столбец условия; «tenders.department» — поле встроенной связи (как у PostgREST для tenders!inner).
const colValue = (r, col) => (col.includes('.') ? col.split('.').reduce((o, k) => o?.[k], r) : r[col])

function applyFilters(rows, filters) {
  return rows.filter((r) => filters.every((f) => {
    if (f.op === 'eq') return String(colValue(r, f.col)) === String(f.val)
    if (f.op === 'is') return f.val === null ? colValue(r, f.col) == null : colValue(r, f.col) === f.val
    if (f.op === 'notnull') return colValue(r, f.col) != null
    if (f.op === 'in') return f.val.map(String).includes(String(colValue(r, f.col)))
    if (f.op === 'gt') return colValue(r, f.col) > f.val
    if (f.op === 'gte') return colValue(r, f.col) >= f.val
    if (f.op === 'lt') return colValue(r, f.col) < f.val
    if (f.op === 'lte') return colValue(r, f.col) <= f.val
    if (f.op === 'ilike') return String(colValue(r, f.col) ?? '').toLowerCase().includes(String(f.val).replace(/^%|%$/g, '').toLowerCase())
    if (f.op === 'or') return f.conds.some((c) => testCond(r, c))
    return true
  }))
}

// Логическое дерево .or() как у PostgREST: «a.eq.1,b.not.in.(x,y),and(c.is.true,or(d.is.false,e.eq.2))».
// Операторы — eq, in, is (null / true / false), любой с not.; прочие стенду не нужны — тогда
// всё условие пропускается, как раньше.
function splitTop(expr) {
  const parts = []
  let depth = 0
  let cur = ''
  for (const ch of expr) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  if (cur) parts.push(cur)
  return parts
}

function parseCond(part) {
  const logic = /^(and|or)\((.*)\)$/.exec(part)
  if (logic) {
    const kids = splitTop(logic[2]).map(parseCond)
    return kids.includes(null) ? null : { logic: logic[1], kids }
  }
  const [col, first, ...rest] = part.split('.')
  const neg = first === 'not'
  const op = neg ? rest.shift() : first
  const val = rest.join('.')
  if (op === 'in') return { col, op, neg, val: val.replace(/^\(|\)$/g, '').split(',') }
  if (op === 'eq' || (op === 'is' && ['null', 'true', 'false'].includes(val))) return { col, op, neg, val }
  return null
}

function testCond(r, c) {
  if (c.logic) return c.logic === 'and' ? c.kids.every((k) => testCond(r, k)) : c.kids.some((k) => testCond(r, k))
  const v = r[c.col]
  const hit = c.op === 'in' ? c.val.includes(String(v))
    : c.op === 'is' ? (c.val === 'null' ? v == null : v === (c.val === 'true'))
      : String(v) === c.val
  return c.neg ? !hit : hit
}

function applyOrder(rows, orders) {
  if (!orders.length) return rows
  return [...rows].sort((a, b) => {
    for (const o of orders) {
      const av = a[o.col]
      const bv = b[o.col]
      if (av === bv) continue
      if (av == null) return 1
      if (bv == null) return -1
      const cmp = av < bv ? -1 : 1
      return o.asc ? cmp : -cmp
    }
    return 0
  })
}

// Список in PostgREST: (a,"b,c","d\"e","f\\g") → ['a', 'b,c', 'd"e', 'f\\g']. Значение без кавычек кончается запятой, с кавычками — закрывающей
// кавычкой; внутри кавычек \ экранирует следующий знак. Кривой список (как у несмотрящего на кавычки клиента) — ошибка, как 400 у PostgREST.
function parsePostgrestList(text) {
  const t = text.trim()
  if (!t.startsWith('(') || !t.endsWith(')')) throw Object.assign(new Error(`bad in list: ${text}`), { code: 'PGRST100' })
  const body = t.slice(1, -1)
  const out = []
  let i = 0
  while (i <= body.length) {
    let value = ''
    if (body[i] === '"') {
      i += 1
      for (;;) {
        if (i >= body.length) throw Object.assign(new Error(`unterminated quote: ${text}`), { code: 'PGRST100' })
        const ch = body[i]
        if (ch === '\\') { value += body[i + 1] ?? ''; i += 2; continue }
        if (ch === '"') { i += 1; break }
        value += ch
        i += 1
      }
      if (i < body.length && body[i] !== ',') throw Object.assign(new Error(`junk after quote: ${text}`), { code: 'PGRST100' })
    } else {
      while (i < body.length && body[i] !== ',') { value += body[i]; i += 1 }
    }
    out.push(value)
    i += 1
  }
  return out
}

function builder(table) {
  const q = { table, filters: [], orders: [], op: 'select', count: null, head: false }
  const self = {
    select(cols, opts = {}) {
      if (q.op === 'select') { q.cols = cols; q.count = opts.count || null; q.head = !!opts.head } else { q.returning = true }
      return self
    },
    eq(col, val) { q.filters.push({ op: 'eq', col, val }); return self },
    is(col, val) { q.filters.push({ op: 'is', col, val }); return self },
    in(col, val) { q.filters.push({ op: 'in', col, val }); return self },
    gt(col, val) { q.filters.push({ op: 'gt', col, val }); return self },
    gte(col, val) { q.filters.push({ op: 'gte', col, val }); return self },
    lt(col, val) { q.filters.push({ op: 'lt', col, val }); return self },
    lte(col, val) { q.filters.push({ op: 'lte', col, val }); return self },
    // .filter(столбец, 'in', '("а","б,в","г\\"д")') — список in в записи PostgREST: значения в кавычках, внутри \\ и \" (parsePostgrestList).
    // Прочие операторы стенду не нужны.
    filter(col, op, val) {
      if (op === 'in') q.filters.push({ op: 'in', col, val: parsePostgrestList(String(val)) })
      else if (op === 'eq') q.filters.push({ op: 'eq', col, val })
      return self
    },
    ilike(col, val) { q.filters.push({ op: 'ilike', col, val }); return self },
    neq() { return self },
    not(col, op, val) {
      if (op === 'is' && val === null && window.__fakeNotNull?.includes(table)) q.filters.push({ op: 'notnull', col })
      return self
    },
    // Таймаут запроса (окно «ВОРы и РД») — стенд отвечает сам, отменять нечего.
    abortSignal() { return self },
    // Логическое дерево — parseCond выше; условие с незнакомым оператором пропускается целиком.
    or(expr) {
      const conds = splitTop(String(expr)).map(parseCond)
      if (!conds.includes(null)) q.filters.push({ op: 'or', conds })
      return self
    },
    order(col, opts = {}) { q.orders.push({ col, asc: opts.ascending !== false }); return self },
    range(from, to) { q.range = [from, to]; return self },
    limit(n) { q.limit = n; return self },
    single() { q.single = true; return self },
    maybeSingle() { q.single = true; q.maybe = true; return self },
    insert(rows) { q.op = 'insert'; q.payload = Array.isArray(rows) ? rows : [rows]; return self },
    upsert(rows, opts = {}) { q.op = 'upsert'; q.payload = Array.isArray(rows) ? rows : [rows]; q.onConflict = opts.onConflict; return self },
    update(patch) { q.op = 'update'; q.patch = patch; return self },
    delete() { q.op = 'delete'; return self },
    then(resolve, reject) { return run(q).then(resolve, reject) },
  }
  return self
}

// Строка так, как её отдаёт PostgREST по списку полей cols: названные поля и встроенные связи (window.__fakeRelations).
function shaped(table, row, cols) {
  const out = {}
  for (const item of splitTop(String(cols)).map((s) => s.trim())) {
    if (item === '*') { Object.assign(out, row); continue }
    const embed = /^(?:(\w+):)?(\w+)(?:!\w+)?\((.*)\)$/s.exec(item)
    if (!embed) { out[item] = row[item] ?? null; continue }
    const key = embed[1] || embed[2]
    const relation = window.__fakeRelations?.[table]?.[key]
    if (row[key] !== undefined || !relation) { out[key] = row[key] ?? null; continue }
    const found = tableRows(relation.table).find((r) => r.id === row[relation.column])
    out[key] = found ? shaped(relation.table, found, embed[3]) : null
  }
  return out
}

// Ответ записи с .select(): массив строк, с .single() — одна строка (как PostgREST).
function written(q, affected) {
  if (!q.returning) return { data: null, error: null }
  const data = affected.map((r) => ({ ...r }))
  if (q.single) return data.length ? { data: data[0], error: null } : { data: null, error: { message: 'Строка не найдена', code: 'PGRST116' } }
  return { data, error: null }
}

// Триггер «до записи» отклонил запись (бросил ошибку с кодом) — ответ с ошибкой, как у PostgREST; прочие исключения — как были.
function guard(fn) {
  try {
    fn()
    return null
  } catch (e) {
    if (!e?.code) throw e
    return { data: null, error: { code: e.code, message: e.message, hint: e.hint || null, details: null } }
  }
}

async function run(q) {
  const held = {}
  const result = await perform(q, held)
  // hold.after — обещание теста: запрос уже выполнен (строка записана), а ответ ещё в пути.
  if (held.after) await held.after
  return result
}

async function perform(q, held) {
  stats.active++
  stats.maxActive = Math.max(stats.maxActive, stats.active)
  // ids — сколько значений в фильтре .in(...): по нему видно, перечитан один тендер или все.
  const inFilter = q.filters.find((f) => f.op === 'in')
  stats.requests.push({ table: q.table, op: q.op, range: q.range || null, count: q.count, ids: inFilter ? inFilter.val.map(String) : null })
  const hold = window.__fakeHold?.({ table: q.table, op: q.op, cols: q.cols, filters: q.filters, payload: q.payload, patch: q.patch }) || {}
  held.after = hold.after
  // hold.stale — выборка отвечает строками на момент запроса (база отдала снимок, задержалась сеть): записанное
  // за время задержки в ответ не попадёт.
  const snapshot = hold.stale && q.op === 'select' ? tableRows(q.table).map((r) => ({ ...r })) : null
  await new Promise((r) => setTimeout(r, LATENCY_MS + (hold.delay || 0)))
  // hold.wait — обещание теста: ответ ждёт, пока тест его не выполнит; запрос всё это время числится активным (stats.active).
  if (hold.wait) await hold.wait
  stats.active--
  const fakeError = hold.error || window.__fakeErrors?.[q.table]
    || (q.table==='tender_estimate_versions' && !Object.hasOwn(db,q.table) ? {code:'42P01',message:'relation tender_estimate_versions does not exist'} : null)
  if (fakeError) return { data: null, count: null, error: fakeError }
  const legacyEstimateColumns=q.table==='tender_estimate_items'&&!Object.hasOwn(db,'tender_estimate_versions')&&!db.tender_estimate_items?.some(r=>'version_id' in r)?['version_id','superseded_at']:[]
  const missing = q.op === 'select' && [...(window.__fakeMissingColumns?.[q.table]||[]),...legacyEstimateColumns]
  if (missing) {
    // Колонка названа в списке полей или в условии (.eq/.is/.in): у базы без неё отвечает 42703 и то, и другое.
    const asked = [...String(q.cols || '*').split(',').map((c) => c.trim()), ...q.filters.map((f) => f.col)]
    const absent = missing.find((c) => asked.includes(c))
    if (absent) {
      // Запрос не дошёл до строк: так страница узнаёт, что миграции нет, — в счётчиках загрузок он помечен.
      stats.requests.findLast((r) => r.table === q.table && r.op === 'select').missing = absent
      return { data: null, count: null, error: { code: '42703', message: `column ${q.table}.${absent} does not exist` } }
    }
  }
  const missingWrite = q.op !== 'select' && q.op !== 'delete' && window.__fakeMissingWrites?.includes(q.table) && window.__fakeMissingColumns?.[q.table]
  if (missingWrite) {
    const named = new Set((q.payload || [q.patch || {}]).flatMap((r) => Object.keys(r || {})))
    const absent = missingWrite.find((c) => named.has(c))
    if (absent) return { data: null, count: null, error: { code: 'PGRST204', message: `Could not find the '${absent}' column of '${q.table}' in the schema cache` } }
  }
  const missingEmbed = q.op === 'select' && window.__fakeMissingEmbeds?.[q.table]?.find((c) => String(q.cols || '').includes(`!${c}(`))
  if (missingEmbed) {
    return { data: null, count: null, error: { code: 'PGRST200', message: `Could not find a relationship between '${q.table}' and another table using the hint '${missingEmbed}' in the schema cache` } }
  }
  const rows = snapshot || tableRows(q.table)
  const now = new Date().toISOString()
  const trigger = window.__fakeTriggers?.[q.table]
  const after = window.__fakeAfter?.[q.table]

  if (q.op === 'select') {
    // Отфильтрованный и отсортированный набор кэшируется до следующей записи в
    // таблицу — в настоящей базе страницы отдаёт индекс, и стенд не должен
    // мерить собственную сортировку вместо приложения.
    const cacheKey = JSON.stringify([q.table, q.filters, q.orders, versions[q.table] || 0])
    let sorted = snapshot ? null : sortedCache.get(cacheKey)
    if (!sorted) {
      sorted = applyOrder(applyFilters(rows, q.filters), q.orders)
      if (!snapshot) sortedCache.set(cacheKey, sorted)
    }
    let result = sorted
    const count = q.count ? result.length : null
    if (q.range) result = result.slice(q.range[0], q.range[1] + 1)
    if (q.limit != null) result = result.slice(0, q.limit)
    if (MAX_ROWS > 0) result = result.slice(0, MAX_ROWS)
    if (q.head) return { data: null, count, error: null }
    const data = result.map((r) => (window.__fakeRelations?.[q.table] && q.cols ? shaped(q.table, r, q.cols) : { ...r }))
    if (q.single) {
      if (!data.length) return q.maybe ? { data: null, error: null } : { data: null, error: { message: 'Строка не найдена', code: 'PGRST116' } }
      return { data: data[0], error: null }
    }
    return { data, count, error: null }
  }

  // Запись могла задеть и другие таблицы (триггер «после записи» пишет журнал) — кэш выборок сбрасывается весь.
  if (q.op !== 'select') { touch(q.table); sortedCache.clear() }

  if (q.op === 'insert' || q.op === 'upsert') {
    const keys = q.onConflict ? q.onConflict.split(',').map((s) => s.trim()) : null
    const affected = []
    const generated = window.__fakeGenerated?.[q.table]
    for (const raw of q.payload) {
      const input = generated ? { ...raw, ...generated(raw) } : raw
      const existing = keys ? rows.find((r) => keys.every((k) => String(r[k]) === String(input[k]))) : null
      if (existing) {
        const old = { ...existing }
        const next = { ...existing, ...input, updated_at: now }
        const rejected = guard(() => trigger?.(next, old))
        if (rejected) return rejected
        Object.assign(existing, next)
        after?.('update', existing, old)
        affected.push(existing)
      } else {
        const unique = window.__fakeUnique?.[q.table]
        if (unique && rows.some((r) => unique.every((k) => String(r[k]) === String(input[k])))) {
          return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint (${unique.join(', ')})` } }
        }
        // Значения по умолчанию столбцов (DEFAULT базы): ключа в теле нет — подставляется, явный null (как row_version: null) остаётся null.
        const row = { id: uuid(), created_at: now, updated_at: now, ...window.__fakeDefaults?.[q.table], ...input }
        const rejected = guard(() => trigger?.(row, null))
        if (rejected) return rejected
        rows.push(row)
        after?.('insert', row, null)
        affected.push(row)
      }
    }
    return written(q, affected)
  }

  if (q.op === 'update') {
    const affected = applyFilters(rows, q.filters)
    for (const r of affected) {
      const old = { ...r }
      const next = { ...r, ...q.patch, updated_at: now }
      const rejected = guard(() => trigger?.(next, old))
      if (rejected) return rejected
      Object.assign(r, next)
      after?.('update', r, old)
    }
    return written(q, affected)
  }

  if (q.op === 'delete') {
    const doomed = new Set(applyFilters(rows, q.filters))
    db[q.table] = rows.filter((r) => !doomed.has(r))
    for (const r of doomed) after?.('delete', null, r)
    return { data: q.returning ? [...doomed].map((r) => ({ ...r })) : null, error: null }
  }
  return { data: null, error: null }
}

export const supabase = {
  from: (table) => builder(table),
  rpc: (name, args = {}) => {
    const q = { orders: [], range: null, limit: null }
    const run = async () => {
      stats.active++
      stats.maxActive = Math.max(stats.maxActive, stats.active)
      stats.requests.push({ table: `rpc:${name}`, op: 'rpc', range: q.range, count: null, ids: null, args })
      await new Promise((r) => setTimeout(r, LATENCY_MS))
      stats.active--
      const handler = window.__fakeRpc?.[name]
      if (!handler) return name === 'tender_proposal_replace'
        ? { data: null, error: { code: 'PGRST202', message: 'Function tender_proposal_replace not found' } }
        : { data: null, error: null }
      // Функция могла писать в таблицы — кэш выборок сбрасывается весь.
      sortedCache.clear()
      const res = await handler(args)
      if (!Array.isArray(res?.data) || (!q.orders.length && !q.range && q.limit == null)) return res
      let data = applyOrder(res.data, q.orders)
      if (q.range) data = data.slice(q.range[0], q.range[1] + 1)
      if (q.limit != null) data = data.slice(0, q.limit)
      return { ...res, data }
    }
    const self = {
      order(col, opts = {}) { q.orders.push({ col, asc: opts.ascending !== false }); return self },
      range(from, to) { q.range = [from, to]; return self },
      limit(n) { q.limit = n; return self },
      abortSignal() { return self },
      then(resolve, reject) { return run().then(resolve, reject) },
    }
    return self
  },
  functions: {
    invoke: async (name, opts = {}) => {
      const action = opts.body?.action
      if (name === 's3-presign') (window.__fakeS3Actions ||= []).push({ action, s3_key: opts.body?.s3_key ?? null })
      if (name === 's3-presign' && action === 'upload') {
        const b = opts.body
        const s3Key = `tenders/${b.owner_id}/${uuid()}-${b.file_name}`
        return { data: { s3_key: s3Key, presigned_url: FAKE_S3 + encodeURIComponent(s3Key), expires_in: 900 }, error: null }
      }
      if (name === 's3-presign' && action === 'delete') {
        if (window.__fakeFiles) delete window.__fakeFiles[opts.body.s3_key]
        return { data: { ok: true }, error: null }
      }
      const key = opts.body?.s3_key
      // Все попытки скачать файл (и те, что хранилище стенда не отдаст) — для проверки «не скачивает».
      if (name === 's3-presign' && key) {
        window.__fakePresignRequests ||= []
        window.__fakePresignRequests.push(key)
        window.__fakeLastPresign = opts.body // с параметрами: на скачивание (download, file_name) или для просмотра
      }
      if (name === 's3-presign' && key && window.__fakeFiles?.[key]) {
        window.__fakeFileRequests ||= []
        window.__fakeFileRequests.push(key)
        return { data: { presigned_url: window.__fakeRemoteFiles ? FAKE_S3 + encodeURIComponent(key) : window.__fakeFiles[key] }, error: null }
      }
      return { data: null, error: { message: 'Хранилище недоступно в стенде' } }
    },
  },
  auth: {
    getUser: async () => ({ data: { user: { id: 'user-1' } } }),
    // Вошедший — пользователь роли стенда (fake-role.jsx): тест может сменить или убрать его. __fakeSessionEnded — вход закончился:
    // сессии нет, ошибки тоже, а роль на странице прежняя. __fakeSessionError — сессию прочитать не удалось: как auth-js без связи.
    // __fakeSessionGate — обещание теста: ответ ждёт его (auth-js без связи повторяет запрос десятки секунд). __fakeSessionAsked —
    // сколько раз спрашивали.
    getSession: async () => {
      window.__fakeSessionAsked = (window.__fakeSessionAsked || 0) + 1
      await window.__fakeSessionGate
      if (window.__fakeSessionError) return { data: { session: null }, error: window.__fakeSessionError }
      const user = !window.__fakeSessionEnded && window.__testRole?.user
      return { data: { session: user ? { user } : null }, error: null }
    },
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
  // Онлайн-обновления: подписки запоминаются, событие «с сервера» подаёт тест —
  // window.__realtime.emit('таблица', { eventType, new, old }).
  channel: () => {
    const channel = {
      handlers: [],
      on(_kind, opts, handler) { channel.handlers.push({ table: opts.table, handler }); return channel },
      subscribe(onStatus) { channels.add(channel); onStatus?.('SUBSCRIBED'); return channel },
    }
    return channel
  },
  removeChannel: (channel) => { channels.delete(channel) },
}

export default supabase
