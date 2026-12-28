// Готовность КП подрядчика к подтверждению и состояние подтверждения (миграция 20270413). Без React и базы.
//
// 100 % — это цена у каждой позиции расценки (те же позиции, что считает vorTotals) и годный ответ на каждое поле анкеты.
// Проверка повторяет базу (bid_kp_confirm): кнопка не должна быть доступна там, где база откажет.

// «1 поле», «2 поля», «5 полей».
const plural = (n, one, few, many) => (n % 100 > 10 && n % 100 < 15 ? many : n % 10 === 1 ? one : n % 10 > 1 && n % 10 < 5 ? few : many)
export const fieldsCount = (n) => `${n} ${plural(n, 'поле', 'поля', 'полей')}`
export const fieldsText = (n) => `не заполнено ${fieldsCount(n)}`

// Поля анкеты без годного ответа: пусто или у «выбора из списка» — не из нынешних вариантов.
export function blankFields(fields, answers) {
  return (fields || []).filter((f) => {
    const value = String(answers?.[f.id] ?? '').trim()
    return !value || (f.kind === 'select' && !(f.options || []).includes(value))
  })
}

// totals — итог vorTotals(view, rates).total; fields — активные поля анкеты; answers — { id поля: значение }, что видит подрядчик.
// → { unpriced, blank, ready, leftText, before, anketa }. ready — всё расценено и заполнено; прочитаны ли ведомости, цены и
// анкета, решает рабочее место. anketa — часть подсказки про анкету (на экране — ссылка в «Мою компанию»), before — что перед ней.
export function kpGaps({ totals, fields, answers }) {
  const kinds = [totals?.material, totals?.work].filter(Boolean)
  const items = kinds.reduce((s, k) => s + k.items, 0)
  const unpriced = kinds.reduce((s, k) => s + (k.items - k.priced), 0)
  const blank = blankFields(fields, answers).length
  const anketa = blank ? `анкета — ${fieldsText(blank)}` : ''
  const parts = [unpriced && `без цены ${unpriced} поз.`, anketa].filter(Boolean)
  const leftText = parts.length ? `Осталось: ${parts.join('; ')}` : ''
  return { unpriced, blank, ready: items > 0 && !unpriced && !blank, leftText, before: anketa ? leftText.slice(0, -anketa.length) : '', anketa }
}

// Ключи позиций, входящих в расценку («вид|ключ|единица»): задержанные ведомости в view.positions не входят.
export const kpKeys = (view) => (view?.positions || []).map((p) => p.key)

// Ключи позиций уходят на сервер короткими отпечатками (первые 16 знаков sha256, так же считает bid_kp_confirm): тело запроса
// ограничено 2 МБ, а ключи с длинными наименованиями большой расценки в него не помещаются.
export async function kpHashes(keys) {
  const encoder = new TextEncoder()
  return Promise.all(keys.map(async (key) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(key)), 0, 8),
    (b) => b.toString(16).padStart(2, '0')).join('')))
}

// Тело bid_kp_confirm. page — то, что на странице: keys — ключи позиций расценки (kpKeys), docs — все действующие файлы ВОР,
// priced — вошедшие в расценку, skipped — неразобранные (остальные из docs ждут отдел). База сверяет это со своим набором.
export async function kpConfirmArgs(tenderId, { keys, docs, priced, skipped }) {
  return { p_tender: tenderId, p_docs: docs, p_priced: priced, p_skipped: skipped, p_hashes: await kpHashes(keys) }
}

// Что показывать. state — строка bid_kp_state (или черновика) | null (не подтверждали); editable — расценку можно менять;
// supported — в базе есть подтверждение КП; failed — отметку прочитать не удалось; incomplete — в прочитанной расценке есть
// позиции без цены (ведомость вошла в расценку уже после подтверждения).
//   legacy — прежний портал: кнопки нет, значки ✓ видны всегда; error — не прочиталось, «Повторить»;
//   confirmed — подтверждено и не устарело; stale — подтверждали, но после этого менялись цены, анкета или ВОР;
//   confirm — ещё не подтверждали; closed — менять уже нельзя, а действующего подтверждения нет;
//   closed-stale — менять нельзя, отметка действует, но устарела (так же видит отдел).
export function kpView({ state, editable, supported = true, failed = false, incomplete = false }) {
  if (failed) return 'error'
  if (!supported) return 'legacy'
  if (state && !state.reset_at && !state.stale_vor && !state.stale_form && !(editable && incomplete)) return 'confirmed'
  if (!editable) return state && !state.reset_at ? 'closed-stale' : 'closed'
  return state ? 'stale' : 'confirm'
}

// Почему КП надо подтвердить снова (mode 'stale'). Отметку снял сам подрядчик (reset_at) — прежний текст; иначе — что изменилось:
// ВОР отдела (или прибавились позиции без цены) и (или) поля анкеты.
export const KP_STALE_TEXT = {
  edit: 'Цены или анкета изменились после подтверждения — подтвердите КП снова',
  vor: 'Отдел обновил ВОР — проверьте цены и подтвердите КП снова',
  form: 'В анкете появились новые поля — заполните и подтвердите КП снова',
}
export function kpStaleNotes({ state, incomplete = false }) {
  if (state?.reset_at) return [KP_STALE_TEXT.edit]
  const notes = []
  if (state?.stale_vor || incomplete) notes.push(KP_STALE_TEXT.vor)
  if (state?.stale_form) notes.push(KP_STALE_TEXT.form)
  return notes
}

// Ведомости, не вошедшие в подтверждённое КП: titles — их названия на момент подтверждения.
export const kpSkippedText = (titles) => (titles || []).map((title) => `Ведомость «${title}» не разобрана и в КП не вошла.`)

// Подпись подтверждения для отдела («Расценки подрядчиков»). mark — строка bid_admin_kp_confirmations; нет строки — «—».
const shortAt = (value) => new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
export function kpMarkText(mark) {
  if (!mark) return '—'
  if (mark.reset_at) return `снято правкой ${shortAt(mark.reset_at)}`
  const stale = [mark.stale_vor && 'ВОР', mark.stale_form && 'анкета'].filter(Boolean)
  return `подтверждено ${shortAt(mark.confirmed_at)}${stale.length ? ` · устарело: ${stale.join(', ')}` : ''}`
}
