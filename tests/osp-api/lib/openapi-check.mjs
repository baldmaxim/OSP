// Проверка значения по схеме OpenAPI 3.0 — ровно то подмножество, которым пользуется выжимка EstiMat
// (tests/osp-api/fixtures/estimat-openapi-*.json): $ref на components.schemas, type, nullable, enum, properties, required,
// additionalProperties: false, items, format uuid, minimum, minLength, maxLength. Схема без type ({}) — любое значение.
// default — описание значения по умолчанию, не подстановка значения при проверке.
// Незнакомое ключевое слово схемы — ошибка проверки, а не пропуск: выжимка не должна молча проверять меньше, чем обещает.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KNOWN = new Set(['type', 'nullable', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'format', 'minimum',
  'minLength', 'maxLength', 'description', '$ref', 'default'])

const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

// → массив текстов ошибок (пустой — значение подходит).
export function checkSchema(schema, value, components, at = '$') {
  const errors = []
  walk(schema, value, at)
  return errors

  function walk(s, v, p) {
    if (!s || typeof s !== 'object') { errors.push(`${p}: схема не объект`); return }
    for (const key of Object.keys(s)) if (!KNOWN.has(key)) errors.push(`${p}: незнакомое слово схемы ${key}`)
    if (s.$ref) {
      const name = String(s.$ref).replace('#/components/schemas/', '')
      const target = components?.schemas?.[name]
      if (!target) { errors.push(`${p}: нет схемы ${s.$ref}`); return }
      walk(target, v, p)
      return
    }
    if (v === null) {
      if (s.type && !s.nullable) errors.push(`${p}: null там, где ${s.type}`)
      return
    }
    if (s.enum && !s.enum.includes(v)) errors.push(`${p}: ${JSON.stringify(v)} вне перечня`)
    switch (s.type) {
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
      default:
        errors.push(`${p}: незнакомый тип ${s.type}`)
    }
  }
}
