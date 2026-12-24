// Защищённые колонки шлюза данных /api/db: src/data/db-protected-columns.json → решение по запросу и телу.
//
// Колонки из списка обычный путь шлюза не читает и не пишет ни у кого — у сотрудника, администратора, подрядчика, учётки с
// регистрации и без входа — и независимо от режимов проверки разделов (src/lib/dbSections.js, «log» или «enforce»). Шлюз
// зовёт эту проверку до прав разделов и не смотрит на роль. Список только сужает доступ: allow*.json и db-sections.json он
// не расширяет. Читают такие колонки отдельные серверные методы, не шлюз.
//
// Что проверяется. Запрос разбирается, если у него есть связи в select (любой таблицы) или верхняя таблица защищена; запрос без
// связей к незащищённой таблице уходит как есть. Для защищённой таблицы (верхней или связанной в select на любой глубине — под
// псевдонимом, с подсказкой связи, в развороте «...») отказ получает:
//   • колонка в select — по имени, с псевдонимом, приведением типа, json-путём; любой токен-идентификатор в записи колонки
//     считается упоминанием (лишнее срабатывание на странной записи лучше пропуска);
//   • колонка в фильтре — прямом, вложенном («связь.колонка»), внутри or / and / not.or / not.and на любой вложенности;
//   • колонка в order (и «связь(колонка)», и вложенный «связь.order»), в columns и on_conflict;
//   • ключ тела записи (объект или любой элемент массива); тело не JSON — тоже отказ.
// Кроме того, у защищённой таблицы имя поля в select, фильтрах, or / and, order, columns, on_conflict и теле записи обязано быть из перечня
// columns. Запрета защищённых имён мало: неизвестное имя PostgREST передаёт в базу как "таблица"."имя", а PostgreSQL читает это как вызов
// функции от строки — «to_jsonb», «row_to_json», «to_json», «record_out», приведение «text» отдают всю строку вместе с защищёнными колонками.
// Имена разбираются так же, как их читает PostgREST (src/lib/postgrestSyntax.js).
// Путь связи в условии, order, or и and PostgREST читает по имени ИЛИ псевдониму связи, без пробелов по краям и без двойных кавычек
// вокруг имени: такие сегменты приводятся к одному виду, связь ищется и по псевдониму, и по имени отношения. Сегмент, который в select не
// нашёлся, при защищённой таблице в запросе — отказ, а не откат к верхней таблице и не пропуск.
// Связь по имени колонки-ключа («winner_counterparty_id(id, ogrn)») PostgREST тоже принимает за вложение в таблицу этого ключа.
// Поэтому вложение, чьё имя не входит в известные таблицы шлюза (relations: allow.json), — отказ в любом запросе.
// «*» в select (и пустой select у верхней таблицы) не отказ, а переписывается в явный перечень базовых колонок таблицы:
// прежний интерфейс и закэшированные сборки продолжают работать. Ответ записи (Prefer: return=representation) без select
// получает тот же перечень. Колонки, которых нет ни в перечне, ни в защищённых, «*» не раскрывает: новая колонка скрыта,
// пока её не внесут (fail-closed).
//
// Проверка сверена с настоящим PostgREST той версии, что на сервере: tests/db/protected-columns-postgrest.test.mjs.
//
// Возможность образа. GUARD_CAPABILITY — имя, которое образ API объявляет меткой ru.su10.osp.capabilities (deploy/docker/api.Dockerfile) и
// под которым владелец закрепляет нижнюю границу выпуска (deploy.sh require-capability). Метка двоичная: образ либо объявляет имя, либо
// нет, — поэтому исправление обхода защиты (как правка путей связи 18.12.2026) само границу не поднимает, и старый уязвимый образ остался бы
// «совместимым». Правило: при КАЖДОМ исправлении обхода защиты колонок значение меняется (`counterparty-focus-guard-2`, `-3`, …), в метке
// образа остаются и прежние имена (список через запятую), а владелец после выкладки закрепляет новое имя командой require-capability.
// История имён: `counterparty-focus-guard` — первый выпуск (22.12.2026, пять колонок отчёта); `counterparty-focus-guard-2` — колонка
// `focus_details` (расширенные сведения детальной выгрузки, миграция 20270405): прежний образ не знает её в protected и при существующей колонке
// отдал бы её через select=focus_details (и принял бы запись в неё), поэтому образ с `-2` обязан быть выложен и закреплён ДО этой миграции.
// `counterparty-focus-guard-3` (23.12.2026) — закрыт обход защиты через запрос, который шлюз и PostgREST читали по-разному: «#» (всё дальше
// отрезалось, например select, и уходили все колонки), «\» в именах колонок, байт NUL (PostgREST обрезает на нём имя), имя колонки в or / and,
// спрятанное кавычками, скобками или пробелом, неизвестное имя колонки, которое база читает как функцию от строки, и пустой элемент select
// («select=,id»: PostgREST читает пустой список, отбрасывает остаток и делает SELECT *). Миграции нет. Исправление — в src/routes/dbGateway.js
// (addressProblem, logicColumnProblem, nulProblem), src/lib/postgrestSyntax.js (разбор целиком) и в этом файле (только имена из перечня columns).
// Проверка `migrate` в scripts/deploy-server.sh знает пары «миграция → имя»: 20270330 → первое имя (GUARDED_CAPABILITY), 20270405 → `-2`
// (GUARDED_CAPABILITY_2); граница копит имена, метка образа сохраняет прежние. Связь значения с меткой, с этой проверкой и с поведением шлюза:
// tests/deploy/deploy-capability-floor.test.mjs.
export const GUARD_CAPABILITY = 'counterparty-focus-guard-3'
import fs from 'node:fs'
import { columnNames, logicFields, logicPath, normName, orderTerms, treePath } from './postgrestSyntax.js'

const IDENT = /^[a-z_][a-z0-9_]*$/
// Вложенность связей и условий: настоящие запросы — до 5 уровней; глубже — отказ (разбор рекурсивный, а адрес до 16 КБ позволяет тысячи скобок).
const MAX_DEPTH = 32
const TOKEN = /[A-Za-z_][A-Za-z0-9_]*/g
// Операторы фильтра PostgREST: по первому из них в «поле.оператор.значение» отделяется поле от значения.
const FILTER_OPS = new Set([
  'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'match', 'imatch', 'in', 'is', 'isdistinct',
  'fts', 'plfts', 'phfts', 'wfts', 'cs', 'cd', 'ov', 'sl', 'sr', 'nxr', 'nxl', 'adj', 'not',
])

export const PROTECTED_COLUMNS_URL = new URL('../data/db-protected-columns.json', import.meta.url)

// ── Список ───────────────────────────────────────────────────────────────────
// → { tables: Map(имя → { protected: Set, columns: [] }) }. Пустой список (tables: {}) ничего не защищает: так проверяет себя тест.
export function validateProtectedColumns(cfg) {
  if (!cfg || typeof cfg !== 'object' || !cfg.tables || typeof cfg.tables !== 'object' || Array.isArray(cfg.tables)) {
    throw new Error('db-protected-columns: нужен объект tables')
  }
  const tables = new Map()
  for (const [name, t] of Object.entries(cfg.tables)) {
    const where = `db-protected-columns: ${name}`
    if (!IDENT.test(name)) throw new Error(`${where} — имя таблицы строчными буквами`)
    const list = (key) => {
      const value = t?.[key]
      if (!Array.isArray(value) || value.length === 0 || !value.every((c) => typeof c === 'string' && IDENT.test(c))) {
        throw new Error(`${where}.${key} — непустой список имён колонок строчными буквами`)
      }
      if (new Set(value).size !== value.length) throw new Error(`${where}.${key} — повтор колонки`)
      return value
    }
    const guarded = list('protected')
    const columns = list('columns')
    const both = columns.find((c) => guarded.includes(c))
    if (both) throw new Error(`${where} — колонка ${both} и защищённая, и в перечне для «*»`)
    tables.set(name, { protected: new Set(guarded), columns })
  }
  return { tables }
}

export function loadProtectedColumns(url = PROTECTED_COLUMNS_URL) {
  return validateProtectedColumns(JSON.parse(fs.readFileSync(url, 'utf8')))
}

// ── Разбор ───────────────────────────────────────────────────────────────────
const tokensOf = (text) => String(text).toLowerCase().match(TOKEN) || []
const hitIn = (table, text) => tokensOf(text).find((t) => table.protected.has(t)) || null
const protectedIn = (cfg, text) => {
  const tokens = tokensOf(text)
  for (const t of cfg.tables.values()) { const hit = tokens.find((x) => t.protected.has(x)); if (hit) return hit }
  return null
}

// Разделение по запятым верхнего уровня: скобки и двойные кавычки (со слешем-экранированием) вложены.
function splitTop(text) {
  const out = []
  let depth = 0
  let quote = false
  let cur = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < text.length) cur += text[++i]
      else if (ch === '"') quote = false
      continue
    }
    if (ch === '"') quote = true
    else if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) throw new Error('лишняя закрывающая скобка')
    } else if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (quote || depth !== 0) throw new Error('не закрыта скобка или кавычка')
  out.push(cur)
  return out.filter((s) => s !== '')
}

// Дерево select: { items: [{ raw } | { head, key, rel, child }], byName: Map(имя связи → [узлы]) }. Пробелы убраны (как в dbSections.parseSelect).
function parseSelectTree(select) {
  const text = String(select ?? '').replace(/\s+/g, '') || '*'
  let i = 0
  const node = (depth) => {
    if (depth > MAX_DEPTH) throw new Error('слишком глубокая вложенность')
    const items = []
    for (;;) {
      let item = ''
      while (i < text.length && text[i] !== ',' && text[i] !== '(' && text[i] !== ')') item += text[i++]
      if (text[i] === '(') {
        i += 1
        const child = node(depth + 1)
        if (text[i] !== ')') throw new Error('не закрыта скобка')
        i += 1
        items.push({ head: item, ...headOf(item), child })
      } else if (item) {
        items.push({ raw: item })
      }
      if (text[i] === ',') { i += 1; continue }
      return { items }
    }
  }
  const root = node(0)
  if (i !== text.length) throw new Error('непонятная запись или лишняя скобка')
  return root
}

// «...alias:table!hint!inner» → { key, rel }. Всё, что не имя, — ошибка (то же, что отказывает embeddedRelations шлюза).
function headOf(head) {
  let name = head.startsWith('...') ? head.slice(3) : head
  if (name.includes('::')) throw new Error('приведение типа перед скобкой')
  const colon = name.indexOf(':')
  const alias = colon === -1 ? null : name.slice(0, colon)
  name = (colon === -1 ? name : name.slice(colon + 1)).split('!')[0]
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || (alias !== null && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias))) throw new Error('непонятное имя связи')
  return { key: alias || name, rel: name }
}

// Узлам — имя таблицы, её запись в списке (или null), путь из ключей и индекс связей: по псевдониму и по имени отношения (как читает PostgREST).
function annotate(cfg, node, rel, path) {
  node.tableName = rel
  node.table = cfg.tables.get(rel.toLowerCase()) || null
  node.path = path
  node.byName = new Map()
  for (const item of node.items) {
    if (!item.child) continue
    annotate(cfg, item.child, item.rel, [...path, item.key])
    for (const name of new Set([normName(item.key), normName(item.rel)])) node.byName.set(name, [...(node.byName.get(name) || []), item.child])
  }
}

function eachNode(node, fn) {
  fn(node)
  for (const item of node.items) if (item.child) eachNode(item.child, fn)
}

const reason = (node, what) => (node.path.length ? `${node.tableName} (связь ${node.path.join('.')}: ${what})` : `${node.tableName} (${what})`)

// Дальше по именам связей (сегменты уже приведены normName) от этих узлов; keepLast — последний сегмент оставить колонке. → { nodes, used }.
function walk(from, segs, keepLast) {
  let nodes = from
  let used = 0
  while (used < segs.length - (keepLast ? 1 : 0)) {
    const next = nodes.flatMap((n) => n.byName.get(segs[used]) || [])
    if (next.length === 0) break
    nodes = next
    used += 1
  }
  return { nodes, used }
}

// Условие or / and: «(поле.оператор.значение, and(…), not.or(…))». Поле — «колонка» (PostgREST путь связи внутри условия не разбирает, но
// «связь.колонка» здесь тоже проверяется). → текст отказа | null.
function logicProblem(nodes, value, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error('слишком глубокая вложенность')
  const v = String(value).trim()
  if (!(v.startsWith('(') && v.endsWith(')'))) throw new Error('условие не в скобках')
  for (const raw of splitTop(v.slice(1, -1))) {
    const piece = raw.trim()
    const nested = /^(?:not\.)?(?:and|or)\((.*)\)$/s.exec(piece)
    if (nested) {
      const inner = logicProblem(nodes, `(${nested[1]})`, depth + 1)
      if (inner) return inner
      continue
    }
    const segs = piece.split('.').map(normName)
    const op = segs.findIndex((s, idx) => idx >= 1 && FILTER_OPS.has(s))
    const field = op === -1 ? segs : segs.slice(0, op)
    const { nodes: reached, used } = walk(nodes, field, true)
    const spec = field.slice(used).join('.')
    for (const n of reached) {
      const hit = n.table && hitIn(n.table, spec)
      if (hit) return reason(n, `условие по колонке ${hit}`)
    }
    // Путь связи внутри условия, которого в select нет: не угадываем, к какой таблице он относится.
    if (field.length - used > 1) return reason(reached[0], `условие: связь ${field.slice(used, -1).join('.')} не найдена в select`)
  }
  return null
}

// ── Запрос ───────────────────────────────────────────────────────────────────
// Порядок order: «колонка[.asc|.desc][.nullsfirst|.nullslast]» и «связь(колонка)» (порядок по колонке связи). → текст отказа | null.
function orderProblem(node, value) {
  for (const raw of splitTop(value)) {
    const item = raw.trim()
    const own = node.table && hitIn(node.table, item)
    if (own) return reason(node, `order: колонка ${own}`)
    const rel = /^([^()]+)\(([^)]*)\)/.exec(item)
    for (const child of rel ? node.byName.get(normName(rel[1])) || [] : []) {
      const inner = child.table && hitIn(child.table, rel[2])
      if (inner) return reason(child, `order: колонка ${inner}`)
    }
  }
  return null
}

// Параметры запроса, кроме select: условия, order, columns, on_conflict. → текст отказа | null; разбор условия может бросить ошибку.
// guarded — в запросе есть защищённая таблица (верхняя или связанная): проверяется всё. Без неё — только условия на колонку: путь связи,
// которого в select нет, и колонка, названная защищённой у любой таблицы, — отказ (PostgREST такой путь отклоняет сам, но не полагаемся).
// Путь связи, которого в select нет, при защищённой таблице — отказ: нельзя угадать, к какой из связей его отнесёт PostgREST.
function paramsProblem(cfg, tree, rootTable, pairs, guarded) {
  const unresolved = (what, path, columnText) => (guarded || protectedIn(cfg, columnText)
    ? `${tree.tableName || 'запрос'} (${what}: связь ${path} не найдена в select)` : null)
  for (const [key, value] of pairs) {
    if (key === 'select') continue
    const segs = key.split('.').map(normName)
    const last = segs[segs.length - 1]
    if (last === 'limit' || last === 'offset') continue
    const logic = last === 'and' || last === 'or'
    if (segs.length === 1 && (last === 'columns' || last === 'on_conflict')) {
      const hit = guarded && rootTable && hitIn(rootTable, value)
      if (hit) return reason(tree, `${last}: колонка ${hit}`)
      continue
    }
    if (logic || last === 'order') {
      if (!guarded) continue
      // «связь.связь.order», «связь.or», «not.or»: путь — всё до последнего слова (и до not).
      const pathLen = segs.length - 1 - (logic && segs[segs.length - 2] === 'not' ? 1 : 0)
      const { nodes, used } = walk([tree], segs.slice(0, pathLen), false)
      if (used < pathLen) return unresolved(logic ? 'условие' : 'order', segs.slice(used, pathLen).join('.'), value)
      for (const n of nodes) {
        const problem = logic ? logicProblem([n], value) : orderProblem(n, value)
        if (problem) return problem
      }
      continue
    }
    // Условие на колонку: «колонка» или «связь.колонка».
    const { nodes, used } = walk([tree], segs, true)
    const spec = segs.slice(used).join('.')
    for (const n of nodes) {
      const hit = n.table && hitIn(n.table, spec)
      if (hit) return reason(n, `условие по колонке ${hit}`)
    }
    if (segs.length - used > 1) {
      const bad = unresolved('условие', segs.slice(used, -1).join('.'), last)
      if (bad) return bad
    }
  }
  return null
}

// ── Только известные колонки ─────────────────────────────────────────────────
// Начало записи колонки в select: «псевдоним:имя», дальше — json-путь, приведение или агрегат. Имени в кавычках или с лишними знаками здесь нет.
const SELECT_ITEM = /^(?:[\p{L}\p{N}_$-]+:(?!:))?([A-Za-z_][A-Za-z0-9_]*)(?=$|->|::|\.)/u
// Пробелы в select убираются перед разбором; пробел между буквами имени PostgREST оставляет — такое имя проверка прочитала бы иначе.
const SPLIT_NAME = /[\p{L}\p{N}_$]\s+[\p{L}\p{N}_$]/u
const EMBED_NULL = /^(?:not\.)?is\.[Nn][Uu][Ll][Ll]/

// → текст отказа | null. Бросает ошибку разбора (шлюз отвечает 400). Для узлов без списка колонок не проверяется ничего.
function unknownProblem(tree, rootTable, pairs) {
  let problem = null
  // Имя из запроса в текст отказа не попадает: он идёт в ответ и журнал.
  const unknown = (node, what) => reason(node, `${what}: колонка не из перечня`)
  const check = (node, what, name) => {
    if (node.table && !node.table.columns.includes(name)) problem ||= unknown(node, what)
  }
  // Условие по имени вложенной связи с is.null — проверка «есть ли связанные строки», а не колонка (так читает PostgREST).
  const condition = (node, f, isNull) => {
    if (isNull && !f.json && node.items.some((i) => i.child && i.key === f.name)) return
    check(node, 'условие', f.name)
  }
  eachNode(tree, (n) => {
    if (!n.table) return
    for (const item of n.items) {
      if (item.child || item.raw === '*') continue
      const name = SELECT_ITEM.exec(item.raw)?.[1]
      if (name === undefined) problem ||= reason(n, 'select: непонятная запись колонки')
      else check(n, 'select', name)
    }
  })
  // Узлы по пути связи (по имени или псевдониму). Пути, которого в select нет, не угадываем.
  const reach = (path) => {
    let nodes = [tree]
    for (const seg of path) nodes = nodes.flatMap((n) => n.byName.get(normName(seg)) || [])
    if (nodes.length === 0) problem ||= `${tree.tableName || 'запрос'} (связь не найдена в select)`
    return nodes
  }
  for (const [key, value] of pairs) {
    if (key === 'select') continue
    if (key === 'columns' || key === 'on_conflict') {
      if (rootTable) for (const name of columnNames(value)) check(tree, key, name)
      continue
    }
    const last = key.split('.').pop()
    if (last === 'limit' || last === 'offset') continue
    if (last === 'and' || last === 'or') {
      const { path, op } = logicPath(key)
      const fields = logicFields(`${op}${value}`)
      for (const node of reach(path)) for (const f of fields) condition(node, f, f.isNull)
    } else if (last === 'order') {
      const { path } = treePath(key)
      const terms = orderTerms(value)
      for (const node of reach(path)) {
        for (const term of terms) {
          if (term.relation === null) { check(node, 'order', term.name); continue }
          const children = node.byName.get(normName(term.relation)) || []
          if (children.length === 0 && node.table) problem ||= reason(node, 'order: связь не найдена в select')
          for (const child of children) check(child, 'order', term.name)
        }
      }
    } else {
      const f = treePath(key)
      for (const node of reach(f.path)) condition(node, f, EMBED_NULL.test(value))
    }
  }
  return problem
}

// Решение по запросу к шлюзу. → { rawQuery } (можно; адрес — возможно, переписанный), { denied } (отказ 403/401) или
// { error } (запрос не разобрался — 400). relations — имена таблиц и представлений шлюза (allow.json): связь с другим именем
// (в том числе имя колонки-ключа) — отказ; не задано — имена связей не проверяются (разбор без шлюза).
export function guardQuery(cfg, { kind, name, method, rawQuery = '', prefer = '', relations = null }) {
  if (!cfg?.tables?.size) return { rawQuery }
  const rootTable = kind === 'table' ? cfg.tables.get(String(name).toLowerCase()) || null : null
  const pairs = [...new URLSearchParams(rawQuery)]
  const selects = pairs.filter(([k]) => k === 'select').map(([, v]) => v)
  const embeds = selects.some((s) => s.includes('('))
  // Условие на колонку связи («связь.колонка»); or, and, order, limit и offset этой связи в запросе без защищённой таблицы ничего не читают.
  const dotted = pairs.some(([k]) => k !== 'select' && k.includes('.') && !/(?:^|\.)(?:not\.)?(?:and|or|order|limit|offset)$/i.test(k.trim()))
  // Нет защищённой верхней таблицы, связей и условий с путём — разбирать нечего.
  if (!rootTable && !embeds && !dotted) return { rawQuery }
  if (selects.length > 1) return { denied: `${rootTable ? String(name) : 'select'} (повторный параметр select)` }

  let tree
  try {
    tree = parseSelectTree(selects[0] ?? '*')
  } catch (err) {
    return { error: `select: ${err.message}` }
  }
  annotate(cfg, tree, rootTable ? String(name) : '', [])

  // select: связи только с известными именами; колонки защищённых узлов (верхнего и связанных); «*» — запоминаем для переписывания.
  let star = false
  let guarded = Boolean(rootTable)
  let problem = null
  eachNode(tree, (n) => {
    if (problem) return
    if (n !== tree && relations && !relations.has(n.tableName)) { problem = `${n.tableName} (связь ${n.path.join('.')}: имя не таблица шлюза)`; return }
    if (!n.table) return
    guarded = true
    for (const item of n.items) {
      if (item.child) continue
      if (item.raw === '*') { star = true; continue }
      const hit = hitIn(n.table, item.raw)
      if (hit) { problem = reason(n, `колонка ${hit}`); return }
      if (item.raw.includes('*')) { problem = reason(n, `непонятная запись ${item.raw}`); return }
    }
  })
  if (problem) return { denied: problem }
  if (!guarded && !dotted) return { rawQuery }
  try {
    problem = paramsProblem(cfg, tree, rootTable, pairs, guarded)
  } catch (err) {
    return { error: `условие: ${err.message}` }
  }
  if (problem) return { denied: problem }
  if (guarded) {
    if (selects.some((s) => SPLIT_NAME.test(s))) return { error: 'select: пробел внутри имени' }
    try {
      problem = unknownProblem(tree, rootTable, pairs)
    } catch (err) {
      return { error: `условие: ${err.message}` }
    }
    if (problem) return { denied: problem }
  }

  // Что вернётся. «*» защищённой таблицы — в явный перечень; у верхней без select ответ со строками (чтение, return=representation) — тот же.
  const wantsRows = method === 'GET' || method === 'HEAD' || /return\s*=\s*representation/i.test(prefer)
  if (!star || (selects.length === 0 && !wantsRows)) return { rawQuery }
  return { rawQuery: withSelect(rawQuery, serialize(tree)) }
}

// Дерево обратно в select; «*» защищённого узла — перечень его колонок без уже названных простым именем.
function serialize(node) {
  const named = new Set(node.items.filter((i) => i.raw !== undefined).map((i) => i.raw.toLowerCase()))
  const out = []
  for (const item of node.items) {
    if (item.child) out.push(`${item.head}(${serialize(item.child)})`)
    else if (item.raw === '*' && node.table) out.push(...node.table.columns.filter((c) => !named.has(c)))
    else out.push(item.raw)
  }
  return out.join(',')
}

const encodeSelect = (text) => encodeURIComponent(text).replace(/%2C/gi, ',').replace(/%3A/gi, ':')

// Строка запроса с новым select: параметр заменяется на месте (остальные — байт в байт), нет — дописывается.
function withSelect(rawQuery, text) {
  const segments = rawQuery ? rawQuery.split('&') : []
  let replaced = false
  const out = segments.map((seg) => {
    if (!replaced && seg !== '' && new URLSearchParams(seg).keys().next().value === 'select') {
      replaced = true
      return `select=${encodeSelect(text)}`
    }
    return seg
  })
  if (!replaced) out.push(`select=${encodeSelect(text)}`)
  return out.join('&')
}

// ── Тело записи ──────────────────────────────────────────────────────────────
// Ключи тела (объект или массив объектов) у защищённой таблицы — только из перечня columns. → текст отказа | null.
export function guardBody(cfg, { kind, name, method, body, contentType = '' }) {
  if (kind !== 'table' || method === 'GET' || method === 'HEAD') return null
  const table = cfg?.tables?.get(String(name).toLowerCase())
  if (!table || !body || body.length === 0) return null
  // CSV и форма называют колонки иначе (заголовок, ключи формы): у защищённой таблицы принимается только JSON.
  if (contentType && !/^application\/json\s*(;|$)/i.test(contentType.trim())) return 'тело — только JSON'
  let data
  try {
    data = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : String(body))
  } catch {
    return 'тело — не JSON'
  }
  for (const row of Array.isArray(data) ? data : [data]) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return 'тело — не объект'
    for (const key of Object.keys(row)) {
      const hit = hitIn(table, key)
      if (hit) return `колонка ${hit}`
      if (!table.columns.includes(key)) return 'колонка не из перечня'
    }
  }
  return null
}
