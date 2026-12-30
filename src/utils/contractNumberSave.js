// Запись с подставленным номером договора. Пока форму заполняли, номер мог уйти другому договору: сервер (или индекс базы) отказывает,
// тогда берётся следующий номер и запись повторяется — человек не ждёт и ничего не вводит заново, но узнаёт, какой номер получился.
import { isNumberStale, isNumberTaken, isSchemeNumberTaken } from './contractNumbering.js'

export const NUMBER_TRIES = 5
// Отказ из-за номера: занят или уже не следующий.
export const isNumberRefusal = (err) => isNumberStale(err) || isNumberTaken(err) || isSchemeNumberTaken(err)

// save(number) → { data, error }; next() → следующий номер (null — номера нет: запись пойдёт без него) или исключение.
// → { data, error, number, renumbered: { from, to } | null }. Номер вписал человек — вызывающий пишет сам, без замены.
export async function saveWithNextNumber({ number, save, next, tries = NUMBER_TRIES }) {
  const from = number
  let current = number
  for (let left = tries; ; left -= 1) {
    const { data = null, error = null } = await save(current)
    if (!error) return { data, error: null, number: current, renumbered: current === from ? null : { from, to: current } }
    const refused = { data: null, error, number: current, renumbered: null }
    if (left <= 1 || !current || !isNumberRefusal(error)) return refused
    let fresh
    // Новый следующий сервер называет сам; иначе спрашиваем. Не ответил — остаётся первый отказ.
    try { fresh = isNumberStale(error) && error.details ? error.details : await next() } catch { return refused }
    if (fresh === current) return refused
    current = fresh || null
  }
}

// Что сказать человеку, если номер сменился при сохранении.
export function renumberedText(renumbered, what = 'этому договору') {
  if (!renumbered) return ''
  return renumbered.to
    ? `Номер ${renumbered.from} успел получить другой договор — ${what} присвоен ${renumbered.to}.`
    : `Номер ${renumbered.from} успел получить другой договор, а следующего нет — сохранено без номера.`
}
