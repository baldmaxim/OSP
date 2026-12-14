// Хеш состояния пакетов API выгрузки заявок ДП/ДС: ТЗ «API выгрузки заявок ДП/ДС», п. 4.7 и приложение А.
//
//   hash = SHA-256(UTF-8(JCS(пакет без верхнего поля "hash"))), шестнадцатеричная запись, нижний регистр.
//
// JCS — канонический JSON по RFC 8785 (https://www.rfc-editor.org/rfc/rfc8785): ключи отсортированы по кодовым
// единицам UTF-16, пробелов нет, числа и строки записаны однозначно. Для значений JSON запись чисел и строк даёт
// сам JSON.stringify (ECMAScript, как требует RFC 8785, раздел 3.2.2), поэтому функция короткая и без внешних
// зависимостей. Программа выгрузки на ПК пересчитывает хеш полученного пакета по тому же правилу и сверяется с теми
// же векторами: tests/fixtures/doc-review/hash-vectors.json. Менять правило нельзя без версии схемы пакета.
//
// Сверх приложения А — только отказ на входе, который не JSON: undefined, функция, символ, BigInt, NaN и
// бесконечность, не простые объекты (Date, Map и т. п.). Приложение А на них молча даёт «undefined» или «{}», а
// клиент увидит в ответе другой JSON и насчитает другой хеш. Для настоящих значений JSON результат тот же.
import { createHash } from 'node:crypto'

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

// Каноническая запись значения JSON.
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

// Хеш состояния пакета: верхнее поле "hash" в расчёт не входит, вложенные поля с таким именем входят.
export function stateHash(body) {
  if (!isPlainObject(body)) throw new TypeError('Хеш состояния считается от объекта пакета')
  const rest = { ...body }
  delete rest.hash
  return createHash('sha256').update(jcs(rest), 'utf8').digest('hex')
}

// ETag индекса: хеш тела целиком в кавычках (у индекса верхнего поля "hash" нет).
export function etagOf(body) {
  return `"${stateHash(body)}"`
}
