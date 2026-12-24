// Готовность КП подрядчика к подтверждению и состояние подтверждения (миграция 20270413). Без React и базы.
//
// 100 % — это цена у каждой позиции расценки (те же позиции, что считает vorTotals) и годный ответ на каждое поле анкеты.
// Проверка повторяет базу (bid_kp_confirm): кнопка не должна быть доступна там, где база откажет.

// «1 поле», «2 поля», «5 полей».
const plural = (n, one, few, many) => (n % 100 > 10 && n % 100 < 15 ? many : n % 10 === 1 ? one : n % 10 > 1 && n % 10 < 5 ? few : many)
export const fieldsText = (n) => `не заполнено ${n} ${plural(n, 'поле', 'поля', 'полей')}`

// Поля анкеты без годного ответа: пусто или у «выбора из списка» — не из нынешних вариантов.
export function blankFields(fields, answers) {
  return (fields || []).filter((f) => {
    const value = String(answers?.[f.id] ?? '').trim()
    return !value || (f.kind === 'select' && !(f.options || []).includes(value))
  })
}

// totals — итог vorTotals(view, rates).total; fields — активные поля анкеты; answers — { id поля: значение }, что видит подрядчик.
// → { unpriced, blank, ready, leftText }. ready — всё расценено и заполнено; прочитаны ли ведомости, цены и анкета, решает
// рабочее место.
export function kpGaps({ totals, fields, answers }) {
  const kinds = [totals?.material, totals?.work].filter(Boolean)
  const items = kinds.reduce((s, k) => s + k.items, 0)
  const unpriced = kinds.reduce((s, k) => s + (k.items - k.priced), 0)
  const blank = blankFields(fields, answers).length
  const parts = []
  if (unpriced) parts.push(`без цены ${unpriced} поз.`)
  if (blank) parts.push(`анкета — ${fieldsText(blank)}`)
  return { unpriced, blank, ready: items > 0 && !unpriced && !blank, leftText: parts.length ? `Осталось: ${parts.join('; ')}` : '' }
}

// Ключи позиций, входящих в расценку («вид|ключ|единица»): задержанные ведомости в view.positions не входят.
export const kpKeys = (view) => (view?.positions || []).map((p) => p.key)

// Что показывать. state — строка bid_kp_state (или черновика) | null (не подтверждали); editable — расценку можно менять;
// supported — в базе есть подтверждение КП.
//   legacy — прежний портал: кнопки нет, значки ✓ видны всегда;
//   confirmed — подтверждено и не устарело; stale — подтверждали, но после этого менялись цены, анкета или ВОР;
//   confirm — ещё не подтверждали; closed — менять уже нельзя, а действующего подтверждения нет.
export function kpView({ state, editable, supported = true }) {
  if (!supported) return 'legacy'
  if (state && !state.reset_at && !state.stale_vor && !state.stale_form) return 'confirmed'
  if (!editable) return 'closed'
  return state ? 'stale' : 'confirm'
}

// Подпись подтверждения для отдела («Расценки подрядчиков»). mark — строка bid_admin_kp_confirmations; нет строки — «—».
const shortAt = (value) => new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
export function kpMarkText(mark) {
  if (!mark) return '—'
  if (mark.reset_at) return `снято правкой ${shortAt(mark.reset_at)}`
  const stale = [mark.stale_vor && 'ВОР', mark.stale_form && 'анкета'].filter(Boolean)
  return `подтверждено ${shortAt(mark.confirmed_at)}${stale.length ? ` · устарело: ${stale.join(', ')}` : ''}`
}
