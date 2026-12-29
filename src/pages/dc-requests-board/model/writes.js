// Записи заявок и перечитывание списка: счётчик правок и предел ожидания ответа. Без React — считается и в тестах.
export const WRITE_TIMEOUT_MS = 20000

// epoch растёт при начале и конце каждой правки: список, прочитанный до этого, устарел. idle() — ждать, пока незаконченных правок не
// останется; зависшая держит не дольше limit.
export function createEditTracker(limit = WRITE_TIMEOUT_MS) {
  let epoch = 0
  let active = 0
  let waiting = []
  return {
    epoch: () => epoch,
    active: () => active,
    idle: () => new Promise((resolve) => (active ? waiting.push(resolve) : resolve())),
    async run(write) {
      epoch += 1
      active += 1
      let open = true
      const close = () => {
        if (!open) return
        open = false
        active -= 1
        if (!active) waiting.splice(0).forEach(resolve => resolve())
      }
      const timer = setTimeout(close, limit)
      try {
        return await write()
      } finally {
        clearTimeout(timer)
        epoch += 1
        close()
      }
    },
  }
}

// Запись с пределом ожидания: запрос прерывается (abortSignal), а если прерывать нечего — ждать всё равно перестаём. Ошибка с
// timeout: true; запоздавший ответ не применяется.
export function writeWithin(query, limit = WRITE_TIMEOUT_MS) {
  const controller = new AbortController()
  let timer = null
  const silence = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('Сервер не ответил'), { timeout: true }))
      controller.abort()
    }, limit)
  })
  return Promise.race([query.abortSignal(controller.signal), silence]).finally(() => clearTimeout(timer))
}
