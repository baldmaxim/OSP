// Обмен справочников: номер попытки записи (p_file.operation_id) для данного запроса. Без базы и без React.
// Пара «отпечаток запроса → номер» живёт выше окна загрузки (во вкладке, в sessionStorage браузера): закрыли окно после обрыва связи
// (исход записи неизвестен), открыли снова, выбрали тот же файл и получили тот же план — запрос уйдёт с тем же номером, и сервер
// ответит прежним ответом, а не запишет вторую загрузку. Изменённый план — другой отпечаток, значит новая попытка.
// Запись удаляется после окончательного ответа (успех или отказ функции) и через сутки.
import { generateUUID } from '../uuid.js'

export const ATTEMPTS_KEY = 'osp:refExchangeAttempts'
export const ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000

// Хэш cyrb53 (53 бита); два прохода с разными зёрнами и длина — отпечаток достаточно длинный, чтобы разные запросы не совпали.
function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

// Отпечаток запроса записи (plan.payload.rpcArgs: вид, файл, строки): тот же запрос — тот же отпечаток.
export function fingerprintOf(rpcArgs) {
  const text = JSON.stringify(rpcArgs)
  return `${text.length}-${cyrb53(text, 0).toString(36)}-${cyrb53(text, 1).toString(36)}`
}

// storage — объект с getItem / setItem (sessionStorage); нет или сломан (приватный режим) — только память вкладки.
export function createAttemptStore({
  storage = null, key = ATTEMPTS_KEY, now = Date.now, ttl = ATTEMPT_TTL_MS, uuid = generateUUID,
} = {}) {
  let memory = {}
  const read = () => {
    let map = memory
    if (storage) {
      try {
        const raw = storage.getItem(key)
        map = raw ? JSON.parse(raw) : {}
        if (!map || typeof map !== 'object' || Array.isArray(map)) map = {}
      } catch { map = memory }
    }
    const fresh = {}
    for (const [fp, v] of Object.entries(map)) if (v && typeof v.id === 'string' && now() - Number(v.at) < ttl) fresh[fp] = v
    return fresh
  }
  const write = (map) => {
    memory = map
    if (!storage) return
    try { storage.setItem(key, JSON.stringify(map)) } catch { /* память вкладки остаётся */ }
  }
  return {
    // Номер попытки для запроса: прежний, если исход той попытки неизвестен, иначе новый.
    idFor(fingerprint) {
      const map = read()
      if (!map[fingerprint]) {
        map[fingerprint] = { id: uuid(), at: now() }
        write(map)
      }
      return map[fingerprint].id
    },
    // Номер, который сохранён после неизвестного исхода (без создания нового).
    peek(fingerprint) {
      return read()[fingerprint]?.id ?? null
    },
    // Окончательный ответ (успех или отказ функции) — попытка закончена.
    forget(fingerprint) {
      const map = read()
      if (map[fingerprint]) {
        delete map[fingerprint]
        write(map)
      }
    },
  }
}
