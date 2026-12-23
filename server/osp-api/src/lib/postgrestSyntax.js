// Разбор адреса запроса так, как его читает PostgREST 16.7 (src/library/PostgREST/ApiRequest/QueryParams.hs). Нужен шлюзу (routes/dbGateway.js,
// addressProblem) и проверкам колонок (dbProtectedColumns.js, dbSections.js): решать по тому же запросу, что уйдёт в базу, а не по похожему.
//
// Перенесены pFieldForest (select), pFieldName, pJsonPath, pTreePath, pLogicTree (со значениями — чтобы найти следующее поле), pOrder, pColumns.
// PostgREST разбирает параметр без требования конца строки и хвост после разобранного молча отбрасывает; если не разобрался первый элемент select,
// список получается пустым и уходит «SELECT *» («select=,id»). Поэтому здесь наоборот: значение обязано разобраться ЦЕЛИКОМ, иначе исключение
// (шлюз отвечает 400). Грамматика местами строже PostgREST (пробел внутри имени, кавычки в select), мягче — нигде. Менять версию PostgREST —
// сверить с её исходниками.

// Символы имени без кавычек: буквы, цифры, «_», пробел, «$». Дефис соединяет части, если за ним не «>» (это уже json-путь). Буквы — только латиница
// и кириллица: букву, которой PostgREST не знает, он за имя не примет и молча отбросит остаток.
const IDENT_CHAR = /[A-Za-z0-9_ $А-Яа-яЁё]/
const JSON_KEY_STOP = '(-:.,>)'
const MAX_DEPTH = 32

// Имя в пути связи как его читает PostgREST: без пробелов по краям и без двойных кавычек вокруг; регистр не различаем (лишнее совпадение — отказ).
export function normName(seg) {
  let name = String(seg).trim()
  if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1).replace(/\\(.)/g, '$1').trim()
  return name.toLowerCase()
}

const fail = () => { throw new Error('запись не разбирается') }
const trimSpaces = (s) => s.replace(/^ +| +$/g, '')

// «"…"» со слешем-экранированием → { value, end } или null, если на этом месте не кавычки.
function quoted(s, i) {
  if (s[i] !== '"') return null
  let value = ''
  for (let j = i + 1; j < s.length; j += 1) {
    if (s[j] === '"') return { value, end: j + 1 }
    if (s[j] === '\\') j += 1
    if (j < s.length) value += s[j]
  }
  return fail()
}

// Части через дефис: каждая — непустая последовательность допустимых символов, пробелы по краям срезаются.
function dashed(s, i, allowed) {
  const parts = []
  let j = i
  for (;;) {
    const start = j
    while (j < s.length) {
      const ch = String.fromCodePoint(s.codePointAt(j))
      if (!allowed(ch)) break
      j += ch.length
    }
    if (j === start) return fail()
    parts.push(trimSpaces(s.slice(start, j)))
    if (s[j] !== '-' || s[j + 1] === '>') return { value: parts.join('-'), end: j }
    j += 1
  }
}

export function fieldName(s, i = 0) {
  return quoted(s, i) || dashed(s, i, (ch) => IDENT_CHAR.test(ch))
}

// «->ключ» и «->>ключ», сколько есть. → позиция после пути.
function jsonPath(s, i) {
  let j = i
  while (s.startsWith('->', j)) {
    j += s.startsWith('->>', j) ? 3 : 2
    const index = /^[+-]?[0-9]+(?=->|::|\.|,|$)/.exec(s.slice(j))
    if (index) j += index[0].length
    else j = (quoted(s, j) || dashed(s, j, (ch) => !JSON_KEY_STOP.includes(ch))).end
  }
  return j
}

const ws = (s, i) => { let j = i; while (s[j] === ' ' || s[j] === '\t') j += 1; return j }
// Разобрано до конца строки (пробелы в хвосте ничего не значат) — иначе PostgREST отбросил бы остаток.
const whole = (s, i) => { if (ws(s, i) < s.length) fail() }

// pField: имя с json-путём, пробелы вокруг. → { name, json, end }.
function field(s, i) {
  const name = fieldName(s, ws(s, i))
  const end = jsonPath(s, name.end)
  return { name: name.value, json: end !== name.end, end: ws(s, end) }
}

// Ключ параметра «связь.связь.колонка->путь». → { path: [связи], name, json }.
export function treePath(key) {
  const segments = [fieldName(key, 0)]
  while (key[segments.at(-1).end] === '.') segments.push(fieldName(key, segments.at(-1).end + 1))
  const last = segments.at(-1)
  const end = jsonPath(key, last.end)
  whole(key, end)
  return { path: segments.slice(0, -1).map((x) => x.value), name: last.value, json: end !== last.end }
}

// Ключ параметра or / and: «связь.not.or». → { path: [связи], op: 'or' | 'and' | 'not.or' | … }.
export function logicPath(key) {
  const segments = [fieldName(key, 0)]
  while (key[segments.at(-1).end] === '.') segments.push(fieldName(key, segments.at(-1).end + 1))
  whole(key, segments.at(-1).end)
  const names = segments.map((x) => x.value)
  const last = names.at(-1)
  return { path: names.slice(0, -1).filter((n) => n !== 'not'), op: names.includes('not') ? `not.${last}` : last }
}

const literal = (s, i, text) => (s.startsWith(text, i) ? i + text.length : -1)
const expect = (s, i, text) => { const j = literal(s, i, text); return j < 0 ? fail() : j }
const plain = (s, i) => { let j = i; while (j < s.length && s[j] !== ',' && s[j] !== ')') j += 1; return j }
const closes = (s, i) => i >= s.length || s[i] === ',' || s[i] === ')'

// Значение внутри or / and: в кавычках (если за ними «,», «)» или конец), массив {…}, иначе всё до «,» или «)».
function logicValue(s, i) {
  if (s[i] === '"') {
    try {
      const q = quoted(s, i)
      if (closes(s, q.end)) return q.end
    } catch { /* незакрытая кавычка — обычное значение */ }
  }
  const array = /^\{[^{}]*\}/.exec(s.slice(i))
  return array ? i + array[0].length : plain(s, i)
}

function listElement(s, i) {
  if (s[i] === '"') {
    try {
      const q = quoted(s, i)
      if (closes(s, q.end)) return q.end
    } catch { /* незакрытая кавычка — обычное значение */ }
  }
  return plain(s, i)
}

const SIMPLE_OPS = ['neq', 'cs', 'cd', 'ov', 'sl', 'sr', 'nxr', 'nxl', 'adj']
const QUANT_OPS = ['eq', 'gte', 'gt', 'lte', 'lt', 'like', 'ilike', 'match', 'imatch']
const FTS_OPS = ['fts', 'plfts', 'phfts', 'wfts']

// pOpExpr внутри or / and. → { end, isNull }.
function opExpr(s, i) {
  let j = literal(s, i, 'not.')
  if (j < 0) j = i
  let k = literal(s, j, 'in.')
  if (k >= 0) {
    k = ws(s, expect(s, ws(s, k), '('))
    for (;;) {
      k = listElement(s, k)
      if (s[k] !== ',') break
      k += 1
    }
    return { end: ws(s, expect(s, ws(s, k), ')')), isNull: false }
  }
  k = literal(s, j, 'is.')
  if (k >= 0) {
    const value = /^(?:null|not_null|true|false|unknown)/i.exec(s.slice(k))
    if (!value) return fail()
    return { end: k + value[0].length, isNull: value[0].toLowerCase() === 'null' }
  }
  k = literal(s, j, 'isdistinct.')
  if (k >= 0) return { end: logicValue(s, k), isNull: false }
  for (const op of FTS_OPS) {
    let n = literal(s, j, op)
    if (n < 0) continue
    const lang = /^\([\p{L}\p{N}_ $]+\)/u.exec(s.slice(n))
    if (lang) n += lang[0].length
    if (s[n] === '.') return { end: logicValue(s, n + 1), isNull: false }
  }
  for (const op of SIMPLE_OPS) {
    const n = literal(s, j, `${op}.`)
    if (n >= 0) return { end: logicValue(s, n), isNull: false }
  }
  for (const op of QUANT_OPS) {
    let n = literal(s, j, op)
    if (n < 0) continue
    const quant = /^\((?:any|all)\)/.exec(s.slice(n))
    if (quant) n += quant[0].length
    if (s[n] === '.') return { end: logicValue(s, n + 1), isNull: false }
  }
  return fail()
}

// Дерево or / and: text = «op» + значение параметра («or(a.eq.1,and(b.eq.2))»). → поля всех условий: [{ name, json, isNull }].
export function logicFields(text) {
  const out = []
  const tree = (i, depth) => {
    if (depth > MAX_DEPTH) throw new Error('слишком глубокая вложенность')
    // Сначала — условие «поле.оператор.значение»; не вышло — вложенное and / or.
    try {
      const f = field(text, i)
      const op = opExpr(text, expect(text, f.end, '.'))
      out.push({ name: f.name, json: f.json, isNull: op.isNull })
      return op.end
    } catch { /* не условие */ }
    let j = literal(text, i, 'not.')
    if (j < 0) j = i
    let k = literal(text, j, 'and')
    if (k < 0) k = expect(text, j, 'or')
    k = ws(text, expect(text, ws(text, k), '('))
    k = tree(k, depth + 1)
    while (text[ws(text, k)] === ',') k = tree(ws(text, ws(text, k) + 1), depth + 1)
    return ws(text, expect(text, ws(text, k), ')'))
  }
  whole(text, tree(0, 0))
  return out
}

// Значение фильтра «not.in.(…)»: оборванный список исключил бы меньше строк, чем написано (на PATCH и DELETE — изменил бы больше).
export function listValue(value) {
  whole(value, opExpr(value, 0).end)
}

// order: «колонка[.asc][.nullslast]» и «связь(колонка)…» через запятую. → [{ relation | null, name, json }].
export function orderTerms(value) {
  const out = []
  let i = 0
  for (;;) {
    i = ws(value, i)
    let relation = null
    let term
    const head = fieldName(value, i)
    if (value[head.end] === '(') {
      relation = head.value
      term = field(value, head.end + 1)
      term.end = expect(value, term.end, ')')
    } else {
      term = field(value, i)
    }
    const tail = /^(?:\.(?:asc|desc))?(?:\.(?:nullsfirst|nullslast))?/.exec(value.slice(term.end))
    i = ws(value, term.end + tail[0].length)
    out.push({ relation, name: term.name, json: term.json })
    if (i >= value.length) return out
    i = expect(value, i, ',')
  }
}

// columns и on_conflict: имена через запятую.
export function columnNames(value) {
  let item = fieldName(value, 0)
  const out = [item.value]
  while (value[ws(value, item.end)] === ',') {
    item = fieldName(value, ws(value, ws(value, item.end) + 1))
    out.push(item.value)
  }
  whole(value, item.end)
  return out
}

// ── select ───────────────────────────────────────────────────────────────────
// Строгий pFieldForest: исключение, если значение не разбирается целиком. Пустая строка и пустая связь «rel()» — можно. Имён в кавычках нет
// (шлюз их в select не принимает), пробела и табуляции — только там, где их пропускает PostgREST; перевода строки нет нигде.
const AGGREGATES = ['sum', 'avg', 'count', 'max', 'min']
const CAST = /^[A-Za-z0-9_ ]*[A-Za-z0-9_][A-Za-z0-9_ ]*/

export function selectSyntax(text) {
  const s = String(text)
  let i = 0
  const skip = () => { i = ws(s, i) }
  const take = (part) => { if (!s.startsWith(part, i)) return false; i += part.length; return true }
  const must = (part) => { if (!take(part)) fail() }
  // Имя: части через дефис; пробелы — только по краям; «$» (таких колонок нет) не принимается.
  const run = () => {
    const start = i
    while (i < s.length && IDENT_CHAR.test(s[i]) && s[i] !== '$') i += 1
    const name = trimSpaces(s.slice(start, i))
    if (!name || name.includes(' ')) fail()
    return name
  }
  const name = () => {
    let out = run()
    while (s[i] === '-' && s[i + 1] !== '>') { i += 1; out += `-${run()}` }
    return out
  }
  const jsonKey = () => {
    const part = () => {
      const m = /^[^(\-:.,>)"\\\p{Cc}]+/u.exec(s.slice(i))
      if (!m) fail()
      i += m[0].length
    }
    part()
    while (s[i] === '-' && s[i + 1] !== '>') { i += 1; part() }
  }
  const jsonArrows = () => {
    while (take('->>') || take('->')) {
      const index = /^-?[0-9]+(?=->|::|\.|,|$)/.exec(s.slice(i))
      if (index) i += index[0].length
      else jsonKey()
    }
  }
  // «::тип» — в имени типа пробелы допустимы («double precision»).
  const cast = () => {
    if (!take('::')) return
    const m = CAST.exec(s.slice(i))
    if (!m) fail()
    i += m[0].length
  }
  const end = () => { if (i < s.length && s[i] !== ',' && s[i] !== ')') fail() }
  const embed = (depth) => {
    // «!подсказка», «!left», «!inner» — не больше двух; после «left» и «inner» PostgREST имя не продолжает.
    for (let n = 0; n < 2 && take('!'); n += 1) if (!take('left') && !take('inner')) { if (s[i] === ' ') fail(); name() }
    must('(')
    if (!take(')')) { forest(depth + 1); must(')') }
  }
  const item = (depth) => {
    skip()
    if (take('...')) { name(); embed(depth); return }
    if (take('*')) { end(); return }
    if (take('count()')) { cast(); end(); return }
    let first = name()
    if (s[i] === ':' && s[i + 1] !== ':') {
      i += 1
      skip()
      if (take('count()')) { cast(); end(); return }
      first = name()
    }
    if (s[i] === '!' || s[i] === '(') { if (first === 'count') fail(); embed(depth); return }
    jsonArrows()
    skip()
    cast()
    if (take('.')) {
      if (!AGGREGATES.some((a) => take(`${a}()`))) fail()
      cast()
    }
    end()
  }
  const forest = (depth) => {
    if (depth > MAX_DEPTH) throw new Error('слишком глубокая вложенность')
    for (;;) {
      item(depth)
      const before = i
      skip()
      if (s[i] !== ',') { i = before; return }
      i += 1
    }
  }
  if (s === '') return
  forest(0)
  if (i !== s.length) fail()
}
