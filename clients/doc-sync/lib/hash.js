// Хеш состояния пакета: ТЗ «API выгрузки заявок ДП/ДС», п. 4.7 и приложение А.
//
//   hash = SHA-256(UTF-8(JCS(пакет без верхнего поля "hash"))), шестнадцатеричная запись, нижний регистр.
//
// Правило то же, что у сервера (server/osp-api/src/lib/docReviewHash.js), но код свой: программа поставляется
// отдельно и не импортирует код портала. Расхождение ловят общие векторы tests/fixtures/doc-review/hash-vectors.json
// (tests/doc-sync/hash.test.mjs) и сравнение с эталоном сервера в сквозных тестах.
// Менять правило нельзя без новой версии схемы пакета (ТЗ, п. 4.9).
import { createHash } from 'node:crypto'

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

// Каноническая запись значения JSON (RFC 8785). Числа и строки пишет JSON.stringify — так требует ECMAScript, на
// котором построен и сервер. Значения вне JSON (undefined, NaN, Date…) отвергаются: молчаливое «undefined» дало бы
// хеш, которого сервер не считал.
export function jcs(value) {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value)
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('Хеш состояния: число должно быть конечным')
      return JSON.stringify(value)
    case 'object':
      if (Array.isArray(value)) return `[${Array.from(value, (item) => jcs(item)).join(',')}]`
      if (isPlainObject(value)) {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${jcs(value[key])}`).join(',')}}`
      }
      throw new TypeError('Хеш состояния: допустимы только простые объекты и массивы')
    default:
      throw new TypeError(`Хеш состояния: тип ${typeof value} не входит в JSON`)
  }
}

// Верхнее поле "hash" в расчёт не входит, вложенные поля с таким именем входят.
export function stateHash(body) {
  if (!isPlainObject(body)) throw new TypeError('Хеш состояния считается от объекта пакета')
  const rest = { ...body }
  delete rest.hash
  return createHash('sha256').update(jcs(rest), 'utf8').digest('hex')
}

// ETag индекса — хеш тела целиком (у индекса верхнего "hash" нет) в кавычках; промежуточный узел мог подставить `W/`.
export const etagOf = (body) => `"${stateHash(body)}"`

// Хеш из заголовка ETag или null, если значение не похоже на хеш состояния (тогда ETag — непрозрачная строка).
export function etagHash(etag) {
  const match = /^(?:W\/)?"([0-9a-f]{64})"$/.exec(String(etag ?? '').trim())
  return match ? match[1] : null
}
