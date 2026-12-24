// Строки select, onConflict и columns, которые портал отправляет в шлюз: разбор исходников src/ деревом (espree из корневых зависимостей).
// Значение выражения — все строки, которые оно может дать: константы (и импортированные), шаблоны, «+», ?:, ||, функции, возвращающие строку,
// [..].join(). Что статически не вычисляется (параметр функции, значение из базы) — попадает в unresolved с местом в коде.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const MAX_VALUES = 64
// Похоже на перечень колонок: «id, …», «*, objects(name)», «objects(name)», «id,x:rel!hint(y)» — латиница в нижнем регистре и знаки select.
// Кусок склейки (кончается запятой) — не перечень.
const LIST = /^\s*(?:\*|[a-z_][a-z0-9_]*)\s*(?=[,(!:])[a-z0-9_\s,*():!]*(?<![,\s:])\s*$/

export function collectPortalQueries(root) {
  const require = createRequire(path.join(root, 'package.json'))
  const espree = require('espree')
  const src = path.join(root, 'src')
  const modules = new Map()

  const children = (node) => Object.entries(node).filter(([k]) => k !== 'parent').flatMap(([, v]) => (Array.isArray(v) ? v : [v]))
    .filter((v) => v && typeof v.type === 'string')

  // Модуль: дерево, у каждой области (программа и функции) — имена и все значения, которые им присваивались.
  const load = (file) => {
    if (modules.has(file)) return modules.get(file)
    const ast = espree.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, loc: true })
    const mod = { file, ast, calls: [] }
    modules.set(file, mod)
    const scope = (parent) => ({ parent, names: new Map(), mod })
    mod.scope = scope(null)
    const bind = (s, name, entry) => { if (!s.names.has(name)) s.names.set(name, []); s.names.get(name).push(entry) }
    const pattern = (s, node) => {
      if (!node) return
      if (node.type === 'Identifier') bind(s, node.name, { unknown: true })
      else for (const child of children(node)) pattern(s, child)
    }
    const visit = (node, s) => {
      let inner = s
      if (/Function/.test(node.type)) {
        if (node.id) bind(s, node.id.name, { fn: node, scope: s })
        inner = scope(s)
        node.scopeOf = inner
        for (const p of node.params) pattern(inner, p)
      } else if (node.type === 'BlockStatement' || node.type === 'ForOfStatement') {
        inner = scope(s)
      }
      if (node.type === 'ImportDeclaration' && node.source.value.startsWith('.')) {
        const base = path.resolve(path.dirname(file), node.source.value)
        const target = [base, `${base}.js`, `${base}.jsx`, path.join(base, 'index.js')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile())
        for (const spec of node.specifiers) if (spec.type === 'ImportSpecifier' && target) bind(s, spec.local.name, { from: target, name: spec.imported.name })
      }
      if (node.type === 'VariableDeclarator') {
        if (node.id.type === 'Identifier') bind(s, node.id.name, node.init ? { value: node.init, scope: s } : { unknown: false, empty: true })
        else pattern(s, node.id)
      }
      if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') {
        let owner = s
        while (owner && !owner.names.has(node.left.name)) owner = owner.parent
        if (owner) bind(owner, node.left.name, node.operator === '+=' ? { append: node.right, scope: s } : { value: node.right, scope: s })
      }
      if (node.type === 'CallExpression') mod.calls.push({ node, scope: inner })
      for (const child of children(node)) visit(child, inner)
    }
    visit(ast, mod.scope)
    return mod
  }

  const lookup = (s, name) => {
    for (let at = s; at; at = at.parent) if (at.names.has(name)) return at.names.get(name)
    return null
  }
  const product = (a, b) => (a && b && a.length * b.length <= MAX_VALUES ? a.flatMap((x) => b.map((y) => x + y)) : null)
  const union = (...lists) => (lists.every(Boolean) ? [...new Set(lists.flat())] : null)

  const returns = (fn) => {
    if (fn.body.type !== 'BlockStatement') return [fn.body]
    const out = []
    const walk = (node) => {
      if (/Function/.test(node.type)) return
      if (node.type === 'ReturnStatement' && node.argument) out.push(node.argument)
      for (const child of children(node)) walk(child)
    }
    walk(fn.body)
    return out
  }
  // Выражение → узел и область, где оно объявлено (для массивов, объектов и функций).
  const resolve = (node, s, depth = 0) => {
    if (node?.type !== 'Identifier' || depth > 8) return { node, scope: s }
    const entries = lookup(s, node.name)
    const entry = entries?.[0]
    if (entry?.fn) return { node: entry.fn, scope: entry.scope }
    if (entry?.value) return resolve(entry.value, entry.scope, depth + 1)
    if (entry?.from) return resolve({ type: 'Identifier', name: entry.name }, load(entry.from).scope, depth + 1)
    return { node: null, scope: s }
  }

  const value = (node, s, seen = new Set()) => {
    if (!node || seen.has(node)) return null
    const next = new Set(seen).add(node)
    const v = (n, at = s) => value(n, at, next)
    switch (node.type) {
      case 'Literal': return typeof node.value === 'string' ? [node.value] : node.value === null ? [] : null
      case 'TemplateLiteral': return node.quasis.reduce((acc, q, i) => {
        const withText = product(acc, [q.value.cooked])
        return i < node.expressions.length ? product(withText, v(node.expressions[i])) : withText
      }, [''])
      case 'BinaryExpression': return node.operator === '+' ? product(v(node.left), v(node.right)) : null
      case 'ConditionalExpression': return union(v(node.consequent), v(node.alternate))
      case 'LogicalExpression': return node.operator === '&&' ? v(node.right) : union(v(node.left), v(node.right))
      case 'Identifier': {
        if (node.name === 'undefined') return []
        const entries = lookup(s, node.name)
        if (!entries) return null
        let out = []
        for (const e of entries) {
          let got = null
          if (e.empty) got = []
          else if (e.value) got = value(e.value, e.scope, next)
          else if (e.from) got = value({ type: 'Identifier', name: e.name }, load(e.from).scope, next)
          else if (e.append) got = union(out, product(out, value(e.append, e.scope, next)))
          if (!got) return null
          out = union(out, got)
        }
        return out
      }
      case 'MemberExpression': {
        const object = resolve(node.object, s)
        if (object.node?.type === 'ObjectExpression') {
          const key = node.computed ? null : node.property.name
          const props = object.node.properties.filter((p) => p.type === 'Property' && (key === null || (p.key.name ?? p.key.value) === key))
          return props.length ? union(...props.map((p) => v(p.value, object.scope))) : null
        }
        return null
      }
      case 'CallExpression': {
        const { callee } = node
        if (callee.type === 'MemberExpression' && !callee.computed) {
          const method = callee.property.name
          if (method === 'trim') return v(callee.object)?.map((x) => x.trim()) ?? null
          if (method === 'replace') {
            const [from, to] = node.arguments.map((a) => (a.type === 'Literal' && typeof a.value === 'string' ? a.value : null))
            return from !== null && to !== null ? v(callee.object)?.map((x) => x.replace(from, to)) ?? null : null
          }
          if (method === 'join') {
            const list = items(callee.object, s, next)
            const sep = node.arguments[0]?.value ?? ','
            if (!list) return null
            return list.reduce((acc, item, i) => product(i ? product(acc, [sep]) : acc, item), [''])
          }
          return null
        }
        const target = resolve(callee, s)
        if (!target.node || !/Function/.test(target.node.type)) return null
        return union(...returns(target.node).map((r) => value(r, target.node.scopeOf ?? target.scope, next)))
      }
      default: return null
    }
  }
  // Массив → список значений каждого элемента (spread разворачивается) или null.
  const items = (node, s, seen) => {
    if (node.type === 'CallExpression' && node.callee.property?.name === 'filter') return items(node.callee.object, s, seen)
    const array = resolve(node, s)
    if (array.node?.type !== 'ArrayExpression') return null
    const out = []
    for (const el of array.node.elements) {
      if (el.type === 'SpreadElement') {
        const inner = items(el.argument, array.scope, seen)
        if (!inner) return null
        out.push(...inner)
      } else {
        const got = value(el, array.scope, seen)
        if (!got) return null
        out.push(got)
      }
    }
    return out
  }

  const files = []
  const walkDir = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walkDir(full)
      else if (/\.jsx?$/.test(e.name)) files.push(full)
    }
  }
  walkDir(src)

  const out = { select: new Map(), onConflict: new Map(), lists: new Map(), unresolved: [] }
  const add = (map, text, at) => { if (!map.has(text)) map.set(text, at) }
  // Перечни колонок вне вызова select() (константы, аргументы обёрток): сюда .select(cols) из unresolved берёт свои строки.
  const lists = (node, mod) => {
    const joined = node.type === 'BinaryExpression' && node.operator === '+'
    if (joined || (node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral') {
      const got = value(node, mod.scope)
      for (const text of got || []) if (LIST.test(text)) add(out.lists, text, `${path.relative(root, mod.file)}:${node.loc.start.line}`)
      // Склеенную строку и шаблон смотрим целиком, а не по кускам.
      if (got) return
    }
    for (const child of children(node)) lists(child, mod)
  }
  for (const file of files.sort()) {
    const mod = load(file)
    lists(mod.ast, mod)
    for (const { node, scope } of mod.calls) {
      const method = node.callee.type === 'MemberExpression' ? node.callee.property.name : null
      const at = `${path.relative(root, file)}:${node.loc.start.line}`
      if (method === 'select' && node.arguments.length) {
        const got = value(node.arguments[0], scope)
        if (got) for (const text of got) add(out.select, text, at)
        else out.unresolved.push(at)
      }
      if (method === 'upsert') {
        const options = node.arguments[1]?.type === 'ObjectExpression' ? node.arguments[1].properties : []
        const conflict = options.find((p) => p.key?.name === 'onConflict')
        for (const text of (conflict && value(conflict.value, scope)) || []) add(out.onConflict, text, at)
      }
    }
  }
  return out
}

// То, что postgrest-js делает со строкой select перед отправкой: убирает пробельные символы вне двойных кавычек.
export function asSent(select) {
  let quoted = false
  return [...select].filter((c) => {
    if (c === '"') quoted = !quoted
    return quoted || !/\s/.test(c)
  }).join('')
}

// Примеры запросов из описаний API (docs/TENDERS_API*.md): значения select из адресов /api/db/…, из таблицы приёмов и из примера клиента.
export function docSelects(text) {
  const out = []
  for (const m of text.matchAll(/(?<![A-Za-z_])select=([^&`"\s|]+(?:,%20[^&`"\s|]+)*)/g)) out.push(decodeURIComponent(m[1]))
  for (const m of text.matchAll(/"select":\s*"([^"]*)"/g)) out.push(m[1])
  return out
}
