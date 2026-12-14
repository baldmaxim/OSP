// Проверка значения по схеме OpenAPI — ровно то подмножество, которым пользуются выжимка EstiMat
// (tests/osp-api/fixtures/estimat-openapi-*.json, OpenAPI 3.0) и документ выгрузки заявок ДП/ДС (docs/doc-review-api.v1.yaml, OpenAPI 3.1):
// $ref на components.schemas, type, nullable, enum, properties, required, additionalProperties: false, items, format uuid, minimum,
// minLength, maxLength. Схема без type ({}) — любое значение. default — описание значения по умолчанию, не подстановка при проверке.
// Для 3.1 добавлено (прежние схемы это не меняет): type списком («["string", "null"]» — значение или null), type: null, anyOf и oneOf
// (подходит хотя бы одна ветка), pattern, format date и date-time, пояснения (title, examples, example) и расширения x-….
// Незнакомое ключевое слово схемы — ошибка проверки, а не пропуск: выжимка не должна молча проверять меньше, чем обещает.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d\d-\d\d$/
const KNOWN = new Set(['type', 'nullable', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'format', 'minimum',
  'minLength', 'maxLength', 'description', '$ref', 'default', 'pattern', 'anyOf', 'oneOf', 'title', 'examples', 'example'])
const known = (key) => KNOWN.has(key) || key.startsWith('x-')

const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

// → массив текстов ошибок (пустой — значение подходит).
export function checkSchema(schema, value, components, at = '$') {
  const errors = []
  walk(schema, value, at)
  return errors

  function walk(s, v, p) {
    if (!s || typeof s !== 'object') { errors.push(`${p}: схема не объект`); return }
    for (const key of Object.keys(s)) if (!known(key)) errors.push(`${p}: незнакомое слово схемы ${key}`)
    if (s.$ref) {
      const name = String(s.$ref).replace('#/components/schemas/', '')
      const target = components?.schemas?.[name]
      if (!target) { errors.push(`${p}: нет схемы ${s.$ref}`); return }
      walk(target, v, p)
      return
    }
    const alternatives = s.anyOf || s.oneOf
    if (alternatives) {
      const results = alternatives.map((alt) => checkSchema(alt, v, components, p))
      if (!results.some((r) => r.length === 0)) errors.push(`${p}: не подходит ни одна ветка схемы (${results.map((r) => r[0]).join('; ')})`)
      return
    }
    const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : []
    if (v === null) {
      if (types.length && !s.nullable && !types.includes('null')) errors.push(`${p}: null там, где ${types.join('|')}`)
      return
    }
    if (s.enum && !s.enum.includes(v)) errors.push(`${p}: ${JSON.stringify(v)} вне перечня`)
    const type = types.filter((t) => t !== 'null')[0]
    if (types.filter((t) => t !== 'null').length > 1) { errors.push(`${p}: несколько типов, кроме null, не поддерживаются`); return }
    switch (type) {
      case undefined:
        return
      case 'object': {
        if (kindOf(v) !== 'object') { errors.push(`${p}: ждали объект, пришло ${kindOf(v)}`); return }
        for (const r of s.required || []) if (!(r in v)) errors.push(`${p}: нет поля ${r}`)
        const props = s.properties || {}
        for (const [k, val] of Object.entries(v)) {
          if (props[k]) walk(props[k], val, `${p}.${k}`)
          else if (s.additionalProperties === false) errors.push(`${p}: лишнее поле ${k}`)
        }
        return
      }
      case 'array':
        if (!Array.isArray(v)) { errors.push(`${p}: ждали массив, пришло ${kindOf(v)}`); return }
        if (s.items) v.forEach((x, i) => walk(s.items, x, `${p}[${i}]`))
        return
      case 'string':
        if (typeof v !== 'string') { errors.push(`${p}: ждали строку, пришло ${kindOf(v)}`); return }
        if (s.format === 'uuid' && !UUID.test(v)) errors.push(`${p}: не uuid`)
        if (s.format === 'date-time' && !Number.isFinite(Date.parse(v))) errors.push(`${p}: не дата-время`)
        if (s.format === 'date' && !(DATE.test(v) && Number.isFinite(Date.parse(v)))) errors.push(`${p}: не дата`)
        if (s.pattern !== undefined && !new RegExp(s.pattern).test(v)) errors.push(`${p}: не подходит под ${s.pattern}`)
        if (s.minLength !== undefined && v.length < s.minLength) errors.push(`${p}: короче ${s.minLength}`)
        if (s.maxLength !== undefined && v.length > s.maxLength) errors.push(`${p}: длиннее ${s.maxLength}`)
        return
      case 'integer':
        if (!Number.isInteger(v)) { errors.push(`${p}: ждали целое, пришло ${JSON.stringify(v)}`); return }
        if (s.minimum !== undefined && v < s.minimum) errors.push(`${p}: меньше ${s.minimum}`)
        return
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${p}: ждали число, пришло ${kindOf(v)}`)
        return
      case 'boolean':
        if (typeof v !== 'boolean') errors.push(`${p}: ждали логическое, пришло ${kindOf(v)}`)
        return
      case 'null':
        errors.push(`${p}: ждали null, пришло ${kindOf(v)}`)
        return
      default:
        errors.push(`${p}: незнакомый тип ${type}`)
    }
  }
}
