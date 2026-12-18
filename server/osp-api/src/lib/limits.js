// Ограничения частоты и параллельности — в памяти процесса: служба одна (deploy/osp-api.service).
// Окно фиксированное, по ключу (пользователь, ключ API или «all»).
export function createRateLimit({ max, windowMs, now = Date.now }) {
  const hits = new Map()
  const prune = (t) => {
    if (hits.size < 10000) return
    for (const [k, e] of hits) if (t - e.start >= windowMs) hits.delete(k)
  }
  return {
    take(key) {
      const t = now()
      const e = hits.get(key)
      if (!e || t - e.start >= windowMs) {
        hits.set(key, { start: t, n: 1 })
        prune(t)
        return true
      }
      if (e.n >= max) return false
      e.n += 1
      return true
    },
    // Предел по ключу уже исчерпан в текущем окне — без траты попытки.
    blocked(key) {
      const e = hits.get(key)
      return Boolean(e && now() - e.start < windowMs && e.n >= max)
    },
  }
}

// Сколько байт одновременно держат в памяти тела запросов. acquire(n) → функция освобождения или null, если не помещается.
export function createByteBudget(total) {
  let used = 0
  return {
    acquire(n) {
      const size = Math.max(0, Number(n) || 0)
      if (used + size > total) return null
      used += size
      let released = false
      return () => {
        if (released) return
        released = true
        used -= size
      }
    },
    used: () => used,
  }
}

// acquire(key) → функция освобождения или null, если по ключу уже max одновременных запросов.
export function createConcurrency(max) {
  const active = new Map()
  return {
    acquire(key) {
      const n = active.get(key) || 0
      if (n >= max) return null
      active.set(key, n + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        const m = (active.get(key) || 1) - 1
        if (m <= 0) active.delete(key)
        else active.set(key, m)
      }
    },
  }
}

export const DEFAULT_LIMITS = {
  // Свой вход: попытки входа с одного адреса клиента (в офисе за одним адресом много людей — лимит мягкий;
  // перебор одной учётки останавливает счётчик по почте в базе); действия администратора с учётками.
  loginPerIp: { max: 60, windowMs: 10 * 60_000 },
  authAdminPerUser: { max: 30, windowMs: 60_000 },
  authPasswordPerUser: { max: 10, windowMs: 10 * 60_000 },
  // Вход через СУ-10: начало входа и возврат с одного адреса. Весь офис — за одним адресом, а сразу после переключения режима
  // входят все разом (два запроса на человека): предел — с запасом на офис; подбора здесь нет — пароль проверяет Keycloak.
  oidcPerIp: { max: 600, windowMs: 60_000 },
  // Регистрация подрядчика (src/routes/signup.js). С одного адреса — мало: заявку подают разово. Общий предел — до расчёта
  // отпечатка пароля: поток заявок не занимает процессор, на котором работает вход сотрудников.
  signupPerIp: { max: 10, windowMs: 60 * 60_000 },
  signupTotal: { max: 60, windowMs: 10 * 60_000 },
  signupChallengePerIp: { max: 30, windowMs: 10 * 60_000 },
  signupTokenPerIp: { max: 30, windowMs: 10 * 60_000 },
  // Шлюз для учётки с регистрации: кабинету хватает с запасом, сохранение цен — порциями раз в 0,6 с.
  dbSelfRegisteredPerUser: { max: 600, windowMs: 60_000 },
  // Одновременно у шлюза: без входа — по адресу, учётке с регистрации — по пользователю; и всего у тех и других. Ответ держится в
  // памяти целиком, а запрос занимает подключение к базе: сотрудникам должно хватать, что бы ни делали остальные.
  dbRestrictedConcurrentPerKey: 8,
  dbRestrictedConcurrentTotal: 30,
  // Подрядчик от администратора (25.11.2026): тот же профиль, что у учётки с регистрации (лимит, 8 одновременных на учётку, тело до
  // 2 МБ), но общий предел одновременных — свой: подрядчики не занимают места публичной страницы и учёток с регистрации, и наоборот.
  dbContractorPerUser: { max: 600, windowMs: 60_000 },
  dbContractorConcurrentTotal: 30,
  // Шлюз данных без входа: публичной странице хватает пары запросов на просмотр.
  dbAnonPerIp: { max: 300, windowMs: 60_000 },
  // Неверные cookie сессии и токены с одного адреса: каждая такая попытка — запрос к базе (или к Supabase). Сверх предела
  // адрес до конца окна получает 429 без обращения к базе; сессии, уже найденные в памяти, работают как обычно.
  authFailPerIp: { max: 60, windowMs: 60_000 },
  // Большие тела шлюза держатся в памяти целиком (пик — около двух размеров тела): всего не больше бюджета и одно большое
  // тело на пользователя (без входа — на адрес). Без этого два параллельных тела по 46 МБ роняли службу (384 МБ).
  dbBodyBudgetBytes: 64 * 1024 * 1024,
  dbLargeBodyBytes: 1024 * 1024,
  dbLargeBodyPerKey: 1,
  aiPerUser: { max: 6, windowMs: 60_000 }, // платный ИИ: 6 запросов в минуту на пользователя
  aiConcurrentPerUser: 1,
  aiConcurrentTotal: 4,
  presignPerUser: { max: 300, windowMs: 60_000 },
  ratesPerKey: { max: 60, windowMs: 60_000 }, // тяжёлый реестр
  ratesConcurrentPerKey: 2,
  // Внешний API «Контрагенты» (/api/counterparties/v1): запросы на ключ — как у расценок (60 в минуту и 2 одновременно). Подпись во
  // вкладке «Доступ к API» (src/utils/apiKeys.js, KEY_LIMITS) сверяется с этими числами тестом tests/tender/api-keys.test.mjs.
  counterpartiesPerKey: { max: 60, windowMs: 60_000 },
  counterpartiesConcurrentPerKey: 2,
  // Загрузка выгрузки «Контур.Фокус» (POST /api/counterparties/v1/imports): своё окно и свои одновременные запросы — редкая тяжёлая
  // операция не делит предел с чтением. Тело файла держится в памяти целиком (пик — около двух-трёх размеров файла: куски, склейка,
  // параметр записи в базу), поэтому всего принимается не больше бюджета — два файла предельного размера (25 МиБ каждый). Тело без
  // Content-Length резервирует весь предел файла. Подпись во вкладке «Доступ к API» (src/utils/apiKeys.js) — по числам чтения;
  // пределы загрузки описаны в docs/COUNTERPARTIES_API.md.
  counterpartiesImportPerKey: { max: 20, windowMs: 60_000 },
  counterpartiesImportConcurrentPerKey: 2,
  counterpartiesImportBodyBudgetBytes: 50 * 1024 * 1024,
  // Выгрузка заявок ДП/ДС (ТЗ, п. 4.8; ключ программы на ПК): 300 запросов в минуту на ключ по всем методам и не больше 4
  // одновременных скачиваний файлов на ключ (второй предел использует GET /files/:id). Подпись во вкладке «Доступ к API»
  // (src/utils/apiKeys.js, KEY_LIMITS) сверяется с этими числами тестом tests/tender/api-keys.test.mjs.
  docReviewPerKey: { max: 300, windowMs: 60_000 },
  docReviewDownloadsPerKey: 4,
}
